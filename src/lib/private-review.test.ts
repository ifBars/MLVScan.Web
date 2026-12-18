import { afterEach, expect, it, vi } from 'vitest'
import { submitPrivateReview } from './private-review'
import { setDiagnosticChoice } from './telemetry'
import { MAX_UPLOAD_BYTES } from './upload-limits'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
const PART = 16 * 1024 * 1024
const reviewId = '12345678-1234-4234-8234-123456789012'
const multipartResponse = (url: string) => new Response(JSON.stringify(
  url.endsWith('/uploads') ? { reviewId, uploadToken: reviewId, partSize: PART }
    : url.includes('/parts/') ? { partNumber: Number(url.split('/').pop()), etag: 'test' } : { reviewId }), { status: 201 })
it('uploads a 5 GB file in bounded parts, then confirms the receipt', async () => {
  const file = new File(['fixture'], 'large.dll')
  Object.defineProperty(file, 'size', { value: MAX_UPLOAD_BYTES })
  const slice = vi.spyOn(file, 'slice').mockReturnValue(new Blob(['part']))
  const fetcher = vi.fn(async (url: string) => multipartResponse(url))
  vi.stubGlobal('fetch', fetcher)
  expect(await submitPrivateReview({ ...input(), file })).toBe(reviewId)
  const partCount = Math.ceil(MAX_UPLOAD_BYTES / PART)
  expect(partCount).toBe(299)
  expect(slice).toHaveBeenCalledTimes(partCount)
  expect(slice).toHaveBeenLastCalledWith((partCount - 1) * PART, partCount * PART)
  expect(fetcher).toHaveBeenCalledTimes(partCount + 2)
  const oversized = new File(['fixture'], 'oversized.dll')
  Object.defineProperty(oversized, 'size', { value: MAX_UPLOAD_BYTES + 1 })
  await expect(submitPrivateReview({ ...input(), file: oversized })).rejects.toThrow('5 GB')
  expect(fetcher).toHaveBeenCalledTimes(partCount + 2)
})
it('retries a part after a transient server error instead of abandoning the upload', async () => {
  vi.useFakeTimers()
  const file = new File(['fixture'], 'large.dll')
  Object.defineProperty(file, 'size', { value: 5 * PART })
  vi.spyOn(file, 'slice').mockReturnValue(new Blob(['part']))
  let failed = false
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/parts/2') && !failed) { failed = true; return new Response('{}', { status: 503 }) }
    return multipartResponse(url)
  })
  vi.stubGlobal('fetch', fetcher)
  const pending = submitPrivateReview({ ...input(), file })
  await vi.runAllTimersAsync()
  expect(await pending).toBe(reviewId)
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/parts/2'))).toHaveLength(2)
})
const input = () => ({ file: new File(['safe fixture'], 'private-canary.dll'), kind: 'false_positive' as const,
  notes: 'private-canary', sourceUrl: '', consent: true })
it('allows private submissions without analytics and sends no cookies', async () => {
  setDiagnosticChoice('declined')
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ reviewId: '12345678-1234-4234-8234-123456789012' }), { status: 201 }))
  vi.stubGlobal('fetch', fetcher)
  expect(await submitPrivateReview(input())).toBe('12345678-1234-4234-8234-123456789012')
  expect(fetcher.mock.calls[0][0]).toContain('/files/private-review')
  const request = fetcher.mock.calls[0][1]
  expect(request.credentials).toBe('omit')
  const metadata = JSON.parse(request.body.get('metadata'))
  expect(metadata).toMatchObject({ shareDiagnostics: false, consentVersion: '3', channel: 'website', submissionKind: 'false_positive' })
})
it('requires file-specific consent, validates size and rejects non-http source URLs', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  await expect(submitPrivateReview({ ...input(), consent: false })).rejects.toThrow('agree')
  await expect(submitPrivateReview({ ...input(), file: new File([], 'empty.dll') })).rejects.toThrow('non-empty')
  await expect(submitPrivateReview({ ...input(), sourceUrl: 'javascript:alert(1)' })).rejects.toThrow('http')
  expect(fetcher).not.toHaveBeenCalled()
})
it('fails closed when private storage is unavailable, without a public fallback', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{}', { status: 503 })); vi.stubGlobal('fetch', fetcher)
  await expect(submitPrivateReview(input())).rejects.toThrow('temporarily unavailable')
  expect(fetcher).toHaveBeenCalledTimes(1)
})
