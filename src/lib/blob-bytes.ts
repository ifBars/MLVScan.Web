/** Message shown when the browser cannot hold a file's bytes in memory for a local scan. */
export const browserMemoryMessage =
  "This file is too large for your browser to scan in memory. Scan it locally with MLVScan.DevCLI, or submit it for private review."

/** Raised when the browser fails to allocate memory for a file it was asked to read. */
export class BrowserMemoryError extends Error {
  constructor(cause?: unknown) {
    super(browserMemoryMessage, cause === undefined ? undefined : { cause })
    this.name = "BrowserMemoryError"
  }
}

/** True for allocation failures, which browsers report as RangeError or a generic out-of-memory error. */
export const isAllocationFailure = (error: unknown): boolean => {
  if (error instanceof RangeError) {
    return true
  }

  return error instanceof Error && /out of memory|allocation failed|array buffer allocation/i.test(error.message)
}

/**
 * Reads a Blob, or a slice of one, into memory.
 *
 * Allocation failures become {@link BrowserMemoryError} so callers can tell the user to use another scan path.
 */
export const readBlobBytes = async (blob: Blob): Promise<Uint8Array> => {
  try {
    if (typeof blob.arrayBuffer === "function") {
      return new Uint8Array(await blob.arrayBuffer())
    }

    // Older engines (and jsdom) lack Blob.arrayBuffer but implement FileReader.
    return new Uint8Array(await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(reader.error ?? new Error("File could not be read"))
      reader.readAsArrayBuffer(blob)
    }))
  } catch (error) {
    if (isAllocationFailure(error)) {
      throw new BrowserMemoryError(error)
    }

    throw error
  }
}
