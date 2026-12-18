import { inflateSync } from "fflate"

import { BrowserMemoryError, isAllocationFailure, readBlobBytes } from "./blob-bytes"

/**
 * Random-access ZIP reader over a Blob.
 *
 * Only the end-of-archive records, the central directory and the entries a caller asks for are read,
 * so a multi-gigabyte mod package with large asset entries never has to fit in memory. ZIP64 archives
 * are supported. Stored and deflated entries can be extracted; other methods and encrypted entries
 * are rejected.
 */

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const LOCAL_HEADER_SIGNATURE = 0x04034b50
const ZIP64_EXTRA_ID = 0x0001

const EOCD_SIZE = 22
const ZIP64_LOCATOR_SIZE = 20
const ZIP64_EOCD_SIZE = 56
const CENTRAL_HEADER_SIZE = 46
const LOCAL_HEADER_SIZE = 30
const MAX_COMMENT_SIZE = 0xffff
const U16_MAX = 0xffff
const U32_MAX = 0xffffffff

/** Upper bound for the central directory; real mod packages are far below this. */
const MAX_CENTRAL_DIRECTORY_BYTES = 256 * 1024 * 1024

const METHOD_STORED = 0
const METHOD_DEFLATE = 8
const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8 = 0x0800

/** Raised when the bytes are not a readable ZIP archive. */
export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ZipFormatError"
  }
}

export type ZipEntry = {
  /** Entry path as stored in the archive. */
  path: string
  method: number
  encrypted: boolean
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

const decoderUtf8 = new TextDecoder("utf-8")
const decoderLatin1 = new TextDecoder("latin1")

const readU64 = (view: DataView, offset: number): number => {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipFormatError("ZIP64 value is out of range")
  }

  return Number(value)
}

const readSlice = async (file: Blob, start: number, end: number): Promise<DataView> => {
  if (start < 0 || end > file.size || start > end) {
    throw new ZipFormatError("ZIP record points outside the archive")
  }

  const bytes = await readBlobBytes(file.slice(start, end))
  if (bytes.byteLength !== end - start) {
    throw new ZipFormatError("ZIP record is truncated")
  }

  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

type DirectoryLocation = { entryCount: number; offset: number; size: number }

const locateCentralDirectory = async (file: Blob): Promise<DirectoryLocation> => {
  if (file.size < EOCD_SIZE) {
    throw new ZipFormatError("File is too small to be a ZIP archive")
  }

  const tailLength = Math.min(file.size, EOCD_SIZE + MAX_COMMENT_SIZE + ZIP64_LOCATOR_SIZE)
  const tailStart = file.size - tailLength
  const tail = await readSlice(file, tailStart, file.size)

  let eocd = -1
  for (let offset = tail.byteLength - EOCD_SIZE; offset >= 0; offset--) {
    if (tail.getUint32(offset, true) === EOCD_SIGNATURE) {
      eocd = offset
      break
    }
  }

  if (eocd < 0) {
    throw new ZipFormatError("ZIP end-of-archive record not found")
  }

  let entryCount = tail.getUint16(eocd + 10, true)
  let size = tail.getUint32(eocd + 12, true)
  let offset = tail.getUint32(eocd + 16, true)

  const needsZip64 = entryCount === U16_MAX || size === U32_MAX || offset === U32_MAX
  const locator = eocd - ZIP64_LOCATOR_SIZE
  if (locator >= 0 && tail.getUint32(locator, true) === ZIP64_LOCATOR_SIGNATURE) {
    const zip64Offset = readU64(tail, locator + 8)
    const zip64 = await readSlice(file, zip64Offset, zip64Offset + ZIP64_EOCD_SIZE)
    if (zip64.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) {
      throw new ZipFormatError("ZIP64 end-of-archive record is invalid")
    }

    entryCount = readU64(zip64, 32)
    size = readU64(zip64, 40)
    offset = readU64(zip64, 48)
  } else if (needsZip64) {
    throw new ZipFormatError("ZIP64 end-of-archive locator not found")
  }

  if (size > MAX_CENTRAL_DIRECTORY_BYTES) {
    throw new ZipFormatError("ZIP central directory is too large")
  }

  return { entryCount, offset, size }
}

const applyZip64Extra = (
  view: DataView,
  extraStart: number,
  extraEnd: number,
  entry: Pick<ZipEntry, "compressedSize" | "uncompressedSize" | "localHeaderOffset">,
): void => {
  let cursor = extraStart
  while (cursor + 4 <= extraEnd) {
    const id = view.getUint16(cursor, true)
    const length = view.getUint16(cursor + 2, true)
    const dataStart = cursor + 4
    if (dataStart + length > extraEnd) {
      break
    }

    if (id === ZIP64_EXTRA_ID) {
      let field = dataStart
      const take = (): number => {
        if (field + 8 > dataStart + length) {
          throw new ZipFormatError("ZIP64 extra field is truncated")
        }

        const value = readU64(view, field)
        field += 8
        return value
      }

      // Fields appear only for values that overflowed, in this fixed order.
      if (entry.uncompressedSize === U32_MAX) entry.uncompressedSize = take()
      if (entry.compressedSize === U32_MAX) entry.compressedSize = take()
      if (entry.localHeaderOffset === U32_MAX) entry.localHeaderOffset = take()
      return
    }

    cursor = dataStart + length
  }
}

/** Lists file entries from the archive's central directory without reading entry data. */
export const listZipEntries = async (file: Blob): Promise<ZipEntry[]> => {
  const directory = await locateCentralDirectory(file)
  const view = await readSlice(file, directory.offset, directory.offset + directory.size)
  const entries: ZipEntry[] = []

  let cursor = 0
  for (let index = 0; index < directory.entryCount; index++) {
    if (cursor + CENTRAL_HEADER_SIZE > view.byteLength || view.getUint32(cursor, true) !== CENTRAL_HEADER_SIGNATURE) {
      throw new ZipFormatError("ZIP central directory is corrupt")
    }

    const flags = view.getUint16(cursor + 8, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const nameStart = cursor + CENTRAL_HEADER_SIZE
    const extraStart = nameStart + nameLength
    const next = extraStart + extraLength + commentLength
    if (next > view.byteLength) {
      throw new ZipFormatError("ZIP central directory is truncated")
    }

    const nameBytes = new Uint8Array(view.buffer, view.byteOffset + nameStart, nameLength)
    const path = ((flags & FLAG_UTF8) !== 0 ? decoderUtf8 : decoderLatin1).decode(nameBytes)
    const entry: ZipEntry = {
      path,
      method: view.getUint16(cursor + 10, true),
      encrypted: (flags & FLAG_ENCRYPTED) !== 0,
      compressedSize: view.getUint32(cursor + 20, true),
      uncompressedSize: view.getUint32(cursor + 24, true),
      localHeaderOffset: view.getUint32(cursor + 42, true),
    }
    applyZip64Extra(view, extraStart, extraStart + extraLength, entry)

    if (!path.endsWith("/")) {
      entries.push(entry)
    }

    cursor = next
  }

  return entries
}

/** Returns the entry's compressed bytes as a lazy slice of the archive. */
const entryDataSlice = async (file: Blob, entry: ZipEntry): Promise<Blob> => {
  const header = await readSlice(file, entry.localHeaderOffset, entry.localHeaderOffset + LOCAL_HEADER_SIZE)
  if (header.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
    throw new ZipFormatError("ZIP local header is invalid")
  }

  const dataStart = entry.localHeaderOffset + LOCAL_HEADER_SIZE + header.getUint16(26, true) + header.getUint16(28, true)
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > file.size) {
    throw new ZipFormatError("ZIP entry data points outside the archive")
  }

  return file.slice(dataStart, dataEnd)
}

/**
 * Extracts one entry as a Blob. Stored entries stay a zero-copy slice of the archive; deflated
 * entries are inflated into a buffer of exactly the declared size.
 */
export const extractZipEntry = async (file: Blob, entry: ZipEntry): Promise<Blob> => {
  if (entry.encrypted) {
    throw new ZipFormatError("Encrypted ZIP entries cannot be scanned")
  }

  const data = await entryDataSlice(file, entry)

  if (entry.method === METHOD_STORED) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new ZipFormatError("Stored ZIP entry has inconsistent sizes")
    }

    return data
  }

  if (entry.method !== METHOD_DEFLATE) {
    throw new ZipFormatError(`Unsupported ZIP compression method ${entry.method}`)
  }

  const compressed = await readBlobBytes(data)
  let inflated: Uint8Array
  try {
    inflated = inflateSync(compressed, { out: new Uint8Array(entry.uncompressedSize) })
  } catch (error) {
    if (isAllocationFailure(error)) {
      throw new BrowserMemoryError(error)
    }

    throw new ZipFormatError("ZIP entry could not be decompressed")
  }

  if (inflated.byteLength !== entry.uncompressedSize) {
    throw new ZipFormatError("ZIP entry size does not match its header")
  }

  return new Blob([inflated as Uint8Array<ArrayBuffer>])
}
