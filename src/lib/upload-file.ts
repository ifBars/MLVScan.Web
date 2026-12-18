import { BrowserMemoryError } from "./blob-bytes"
import { extractZipEntry, listZipEntries } from "./zip-reader"

const supportedAssemblyExtensions = [".dll", ".exe", ".di", ".netmodule"] as const
const invalidUploadMessage = "Please upload a .NET assembly (.dll, .exe, or .netmodule) or a .zip archive containing one"
const missingAssemblyMessage = "This .zip archive does not contain a supported .NET assembly"
const extractedSizeMessage = "The extracted assembly exceeds the browser scan size limit"
const invalidZipMessage = "Failed to read the .zip archive. Make sure it is valid and contains a supported .NET assembly"
const maxArchiveAssemblyCount = 25

const archivePriority = new Map<string, number>([
  [".dll", 0],
  [".exe", 1],
  [".di", 2],
  [".netmodule", 3],
])

const dependencyFolders = new Set([
  "dependencies",
  "lib",
  "libs",
  "managed",
  "translators",
  "userlibs",
])

const dependencyAssemblyPrefixes = [
  "0harmony",
  "harmony",
  "microsoft.",
  "mono.cecil",
  "newtonsoft.",
  "system.",
  "unity.",
  "unityengine.",
]

/**
 * One assembly to scan. `source` is a Blob so large files are never copied on the main thread:
 * a direct upload is the original File, and a stored ZIP entry is a lazy slice of the archive.
 */
export type ResolvedUpload = {
  source: Blob
  fileName: string
  extractedFromArchive: boolean
}

const getLowerCaseExtension = (fileName: string): string => {
  const lastDotIndex = fileName.lastIndexOf(".")
  return lastDotIndex >= 0 ? fileName.slice(lastDotIndex).toLowerCase() : ""
}

const getArchiveEntryName = (entryPath: string): string => {
  const normalizedPath = entryPath.replaceAll("\\", "/")
  const fileName = normalizedPath.split("/").pop()
  return fileName && fileName.length > 0 ? fileName : normalizedPath
}

const normalizeArchiveEntryPath = (entryPath: string): string => {
  return entryPath.replaceAll("\\", "/").toLowerCase()
}

export const isSupportedAssemblyFileName = (fileName: string): boolean => {
  return supportedAssemblyExtensions.includes(getLowerCaseExtension(fileName) as (typeof supportedAssemblyExtensions)[number])
}

export const isZipArchiveFileName = (fileName: string): boolean => {
  return getLowerCaseExtension(fileName) === ".zip"
}

const compareArchiveEntries = (leftPath: string, rightPath: string): number => {
  const leftScore = scoreArchiveEntry(leftPath)
  const rightScore = scoreArchiveEntry(rightPath)
  if (leftScore !== rightScore) {
    return leftScore - rightScore
  }

  const leftExtension = getLowerCaseExtension(leftPath)
  const rightExtension = getLowerCaseExtension(rightPath)
  const leftPriority = archivePriority.get(leftExtension) ?? Number.MAX_SAFE_INTEGER
  const rightPriority = archivePriority.get(rightExtension) ?? Number.MAX_SAFE_INTEGER

  if (leftPriority !== rightPriority) {
    return leftPriority - rightPriority
  }

  return leftPath.localeCompare(rightPath)
}

const scoreArchiveEntry = (entryPath: string): number => {
  const normalizedPath = normalizeArchiveEntryPath(entryPath)
  const segments = normalizedPath.split("/").filter(Boolean)
  const filename = segments.at(-1) ?? normalizedPath
  let score = 20

  if (segments.includes("mods")) {
    score = 0
  } else if (normalizedPath.includes("/bepinex/plugins/") || segments.includes("plugins")) {
    score = 1
  } else if (segments.includes("melonloader")) {
    score = 2
  }

  if (segments.some((segment) => dependencyFolders.has(segment))) {
    score += 100
  }

  if (dependencyAssemblyPrefixes.some((prefix) => filename.startsWith(prefix))) {
    score += 100
  }

  return score
}

export const resolveUploadFile = async (file: File, maxFileSize: number): Promise<ResolvedUpload> => {
  const files = await resolveUploadFiles(file, maxFileSize)
  return files[0]
}

export const resolveUploadFiles = async (file: File, maxFileSize: number): Promise<ResolvedUpload[]> => {
  if (isSupportedAssemblyFileName(file.name)) {
    return [{
      source: file,
      fileName: file.name,
      extractedFromArchive: false,
    }]
  }

  if (!isZipArchiveFileName(file.name)) {
    throw new Error(invalidUploadMessage)
  }

  try {
    // Only the central directory and assembly entries are read; asset entries are never loaded.
    const assemblyEntries = (await listZipEntries(file))
      .filter((entry) => isSupportedAssemblyFileName(getArchiveEntryName(entry.path)))
      .sort((left, right) => compareArchiveEntries(left.path, right.path))

    if (assemblyEntries.length === 0) {
      throw new Error(missingAssemblyMessage)
    }

    if (assemblyEntries.length > maxArchiveAssemblyCount) {
      throw new Error(`This .zip archive contains ${assemblyEntries.length} assemblies, exceeding the package scan limit of ${maxArchiveAssemblyCount}`)
    }

    // Check every declared size before decompressing anything.
    if (assemblyEntries.some((entry) => entry.uncompressedSize > maxFileSize)) {
      throw new Error(extractedSizeMessage)
    }

    const resolved: ResolvedUpload[] = []
    for (const entry of assemblyEntries) {
      resolved.push({
        source: await extractZipEntry(file, entry),
        fileName: getArchiveEntryName(entry.path),
        extractedFromArchive: true,
      })
    }

    return resolved
  } catch (error) {
    if (error instanceof Error) {
      if (error instanceof BrowserMemoryError || error.message === missingAssemblyMessage || error.message === extractedSizeMessage || error.message.includes("package scan limit")) {
        throw error
      }

      throw new Error(invalidZipMessage)
    }

    throw error
  }
}
