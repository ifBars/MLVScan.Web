import * as wasmCore from '@mlvscan/wasm-core'
import type { ScannerStatus } from '@mlvscan/wasm-core'
import { assertRealScanResult, scannerInitOptions, ScannerUnavailableError } from './scanner-guard'
import { BrowserMemoryError, browserMemoryMessage, readBlobBytes } from './blob-bytes'
import type { ScanResult } from '@/types/mlvscan'

export type ScanProgress = {
  phase: string
  completedUnits: number
  totalUnits: number
  percentage: number
  currentItem?: string | null
}

type WasmCoreWithProgress = typeof wasmCore & {
  scanAssemblyWithProgress?: (
    fileBytes: Uint8Array,
    fileName: string,
    onProgress: (progress: ScanProgress) => void
  ) => Promise<ScanResult>
}

const wasmScanner = wasmCore as WasmCoreWithProgress

type ScanWorkerResponse =
  | {
    id: string
    type: "progress"
    progress: ScanProgress
  }
  | {
    id: string
    type: "result"
    ok: true
    result: ScanResult
  }
  | {
    id: string
    type: "error"
    ok: false
    error: string
  }

const getBaseUrl = (): string => {
  // _framework is always at the site root. Use absolute URL to avoid resolution
  // relative to current route (e.g. /scan) which would 404 for /scan/_framework/dotnet.js.
  if (typeof window === 'undefined') return '/'
  const base = import.meta.env.BASE_URL
  const path = base && base !== '/' ? (base.endsWith('/') ? base : `${base}/`) : '/'
  return new URL(path, window.location.origin).href
}

export const initScanner = async () => {
  try {
    await wasmCore.initScanner(scannerInitOptions(getBaseUrl()))
  } catch (error) {
    throw new ScannerUnavailableError(error)
  }
  if (wasmCore.isMockScanner()) {
    throw new ScannerUnavailableError(wasmCore.getInitError() ?? undefined)
  }
}

export const scanAssembly = async (fileBytes: Uint8Array, fileName: string): Promise<ScanResult> => {
  // Ensure scanner is initialized before scanning
  if (!wasmCore.isScannerReady()) {
    await initScanner()
  }
  const result = await wasmCore.scanAssembly(fileBytes, fileName)
  return assertRealScanResult(result as ScanResult)
}

/**
 * Scans one assembly in a dedicated worker.
 *
 * The Blob is posted, not its bytes: structured cloning a Blob shares the underlying data, so the
 * worker is the only place that materializes the file. The main thread reads it only as a fallback.
 */
export const scanAssemblyInWorker = async (
  source: Blob,
  fileName: string,
  onProgress?: (progress: ScanProgress) => void
): Promise<ScanResult> => {
  if (typeof Worker === 'undefined') {
    const fileBytes = await readBlobBytes(source)
    if (wasmScanner.scanAssemblyWithProgress && onProgress) {
      if (!wasmCore.isScannerReady()) {
        await initScanner()
      }
      return assertRealScanResult(await wasmScanner.scanAssemblyWithProgress(fileBytes, fileName, onProgress))
    }

    return scanAssembly(fileBytes, fileName)
  }

  const worker = new Worker(new URL('./scanner.worker.ts', import.meta.url), { type: 'module' })
  const requestId = crypto.randomUUID()

  try {
    return await new Promise<ScanResult>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<ScanWorkerResponse>) => {
        const response = event.data
        if (response.id !== requestId) {
          return
        }

        if (response.type === "progress") {
          onProgress?.(response.progress)
          return
        }

        if (response.ok) {
          try {
            resolve(assertRealScanResult(response.result))
          } catch (error) {
            reject(error)
          }
          return
        }

        reject(new Error(response.error))
      }

      worker.onerror = (event) => {
        reject(new Error(event.message || 'Scanner worker failed'))
      }

      worker.postMessage({
        id: requestId,
        baseUrl: getBaseUrl(),
        source,
        fileName,
      })
    })
  } catch (error) {
    // Out-of-memory in the worker would only repeat, and worse, on the page's own thread.
    if (error instanceof Error && error.message === browserMemoryMessage) {
      throw new BrowserMemoryError(error)
    }

    // The main thread loads the same runtime; retrying there only helps when the worker itself failed.
    console.warn('Scanner worker unavailable, falling back to main-thread scan.', error)
    return scanAssembly(await readBlobBytes(source), fileName)
  } finally {
    worker.terminate()
  }
}

export const isScannerReady = () => wasmCore.isScannerReady()

export const getScannerVersion = async () => wasmCore.getScannerVersion()

export const getSchemaVersion = async () => wasmCore.getSchemaVersion()

/** True when wasm-core switched to its placeholder scanner. The site treats this as unavailable. */
export const isMockScanner = () => wasmCore.isMockScanner()

/** Error that stopped the WASM scanner from starting, or null. */
export const getInitError = () => wasmCore.getInitError()

/** Current scanner status for UI (ready, isMock, initError). */
export const getScannerStatus = (): ScannerStatus => wasmCore.getScannerStatus()

export type { ScannerStatus }
export { ScannerUnavailableError, isScannerUnavailableError, isPlaceholderScanResult } from './scanner-guard'
