import { resolvePublicApiBaseUrl } from './public-api-base-url'
import { DIAGNOSTIC_CONSENT_VERSION, getDiagnosticChoice } from './telemetry'
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL } from './upload-limits'

/** Private review accepts the same files the browser scanner does. */
export const MAX_PRIVATE_SAMPLE_BYTES = MAX_UPLOAD_BYTES
/** Files up to this size use the single-request endpoint; larger files upload in parts. */
const SINGLE_REQUEST_MAX_BYTES = 64 * 1024 * 1024
const PART_SIZE = 16 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 120_000
/** Completing hashes and stores the whole sample server-side, which takes longer for multi-gigabyte files. */
const COMPLETE_TIMEOUT_MS = 10 * 60_000
const MAX_ATTEMPTS = 4
export type SubmissionKind = 'false_positive' | 'suspected_malware' | 'unsure'
export interface PrivateReviewInput { file: File; kind: SubmissionKind; notes: string; sourceUrl: string; consent: boolean }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Sends one request, waiting out 429s and, when `retryTransient` is set, retrying network errors
 * and 5xx responses. Only idempotent steps (part uploads, completion) opt into transient retries.
 */
async function sendWithRetry(url: string, init: RequestInit, timeoutMs: number, retryTransient: boolean): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let result: Response
    try {
      result = await fetch(url, { ...init, credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      if (!retryTransient || attempt >= MAX_ATTEMPTS) throw error
      await sleep(1000 * 2 ** (attempt - 1))
      continue
    }

    const retryable = result.status === 429 || (retryTransient && result.status >= 500)
    if (!retryable || attempt >= MAX_ATTEMPTS) return result
    const seconds = result.status === 429 ? Number(result.headers.get('Retry-After') ?? 60) : 2 ** (attempt - 1)
    await result.body?.cancel()
    await sleep(Math.min(60, Math.max(1, seconds || 60)) * 1000)
  }
}

export async function submitPrivateReview(input: PrivateReviewInput, onProgress?: (percent: number) => void): Promise<string> {
  if (!input.consent) throw new Error('Please agree to private review before submitting.')
  if (input.file.size === 0 || input.file.size > MAX_PRIVATE_SAMPLE_BYTES) throw new Error(`Choose a non-empty file up to ${MAX_UPLOAD_LABEL}.`)
  if (input.notes.length > 4000) throw new Error('Please keep notes under 4,000 characters.')
  const sourceUrl = input.sourceUrl.trim()
  if (sourceUrl && (!/^https?:\/\//i.test(sourceUrl) || sourceUrl.length > 2048)) throw new Error('Use an http or https source link.')
  if (sourceUrl) { try { new URL(sourceUrl) } catch { throw new Error('Enter a valid source link.') } }
  const body = new FormData()
  body.set('file', input.file)
  body.set('metadata', JSON.stringify({ consentVersion: '3', consentTimestamp: new Date().toISOString(),
    channel: 'website', submissionKind: input.kind, notes: input.notes,
    ...(sourceUrl ? { sourceUrl } : {}), shareDiagnostics: getDiagnosticChoice() === 'allowed',
    diagnosticConsentVersion: DIAGNOSTIC_CONSENT_VERSION }))
  const base = resolvePublicApiBaseUrl({ configuredBaseUrl: import.meta.env.VITE_PUBLIC_API_BASE_URL })
  let response: Response
  if (input.file.size <= SINGLE_REQUEST_MAX_BYTES) {
    response = await fetch(`${base}/files/private-review`, {
      method: 'POST', body, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } else {
    const started = await sendWithRetry(`${base}/files/private-review/uploads`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: input.file.name,
        size: input.file.size, metadata: JSON.parse(body.get('metadata') as string) }) }, REQUEST_TIMEOUT_MS, false)
    if (!started.ok) throw new Error('Private upload could not be started. Please try again later.')
    const session = await started.json() as { reviewId: string; uploadToken: string; partSize: number }
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(session.reviewId) || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(session.uploadToken)
      || session.partSize !== PART_SIZE) throw new Error('Invalid private upload session.')
    const endpoint = `${base}/files/private-review/uploads/${session.reviewId}`
    const parts: { partNumber: number; etag: string }[] = []
    for (let offset = 0; offset < input.file.size; offset += session.partSize) {
      const partNumber = parts.length + 1
      // Re-sending a part replaces it, so transient failures are safe to retry.
      const uploaded = await sendWithRetry(`${endpoint}/parts/${partNumber}`, { method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Token': session.uploadToken },
        body: input.file.slice(offset, offset + session.partSize) }, REQUEST_TIMEOUT_MS, true)
        .catch(() => null)
      if (!uploaded?.ok) throw new Error('Upload interrupted. Your submission has not been accepted. Please try again.')
      const part = await uploaded.json() as { partNumber: number; etag: string }
      if (part.partNumber !== partNumber || typeof part.etag !== 'string') throw new Error('Upload part could not be confirmed.')
      parts.push(part)
      onProgress?.(Math.min(99, Math.floor((offset + session.partSize) / input.file.size * 100)))
    }
    // Completion is idempotent: a repeated call returns the existing receipt.
    response = await sendWithRetry(`${endpoint}/complete`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Upload-Token': session.uploadToken }, body: JSON.stringify({ parts }) },
      COMPLETE_TIMEOUT_MS, true)
  }
  if (!response.ok) {
    if (response.status === 413) throw new Error('The file exceeds the private review size limit.')
    if (response.status === 429) throw new Error('Too many submissions. Please wait a minute before trying again.')
    if (response.status === 503) throw new Error('Private review is temporarily unavailable. Your file has not been submitted.')
    throw new Error('The submission could not be confirmed. Please try again later.')
  }
  const receipt: unknown = await response.json()
  if (!receipt || typeof receipt !== 'object' || !('reviewId' in receipt) || typeof receipt.reviewId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(receipt.reviewId)) throw new Error('The submission receipt could not be confirmed.')
  onProgress?.(100)
  return receipt.reviewId
}
