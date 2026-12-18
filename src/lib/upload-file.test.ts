import { describe, expect, it } from "vitest"
import { strToU8, zipSync } from "fflate"

import { readBlobBytes } from "./blob-bytes"
import { isSupportedAssemblyFileName, isZipArchiveFileName, resolveUploadFile, resolveUploadFiles } from "./upload-file"

const createFile = (bytes: Uint8Array, fileName: string): File => {
  return new File([bytes as Uint8Array<ArrayBuffer>], fileName)
}

const createArchiveFile = (entries: Record<string, Uint8Array>, fileName = "archive.zip"): File => {
  return createFile(zipSync(entries), fileName)
}

const sourceBytes = async (source: Blob): Promise<number[]> => Array.from(await readBlobBytes(source))

/** Builds a single-entry stored ZIP64 archive, the layout large mod packages use past 4 GiB. */
const createZip64Archive = (entryPath: string, data: Uint8Array): Uint8Array => {
  const name = strToU8(entryPath)
  const parts: Uint8Array[] = []
  let offset = 0
  const push = (bytes: Uint8Array) => {
    parts.push(bytes)
    offset += bytes.byteLength
  }
  const record = (size: number, write: (view: DataView) => void) => {
    const bytes = new Uint8Array(size)
    write(new DataView(bytes.buffer))
    return bytes
  }

  push(record(30, (view) => {
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 45, true)
    view.setUint16(6, 0x0800, true)
    view.setUint32(18, 0xffffffff, true)
    view.setUint32(22, 0xffffffff, true)
    view.setUint16(26, name.byteLength, true)
    view.setUint16(28, 20, true)
  }))
  push(name)
  push(record(20, (view) => {
    view.setUint16(0, 0x0001, true)
    view.setUint16(2, 16, true)
    view.setBigUint64(4, BigInt(data.byteLength), true)
    view.setBigUint64(12, BigInt(data.byteLength), true)
  }))
  push(data)

  const centralOffset = offset
  push(record(46, (view) => {
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, 45, true)
    view.setUint16(6, 45, true)
    view.setUint16(8, 0x0800, true)
    view.setUint32(20, 0xffffffff, true)
    view.setUint32(24, 0xffffffff, true)
    view.setUint16(28, name.byteLength, true)
    view.setUint16(30, 28, true)
    view.setUint32(42, 0xffffffff, true)
  }))
  push(name)
  push(record(28, (view) => {
    view.setUint16(0, 0x0001, true)
    view.setUint16(2, 24, true)
    view.setBigUint64(4, BigInt(data.byteLength), true)
    view.setBigUint64(12, BigInt(data.byteLength), true)
    view.setBigUint64(20, 0n, true)
  }))
  const centralSize = offset - centralOffset

  const zip64Offset = offset
  push(record(56, (view) => {
    view.setUint32(0, 0x06064b50, true)
    view.setBigUint64(4, 44n, true)
    view.setUint16(12, 45, true)
    view.setUint16(14, 45, true)
    view.setBigUint64(24, 1n, true)
    view.setBigUint64(32, 1n, true)
    view.setBigUint64(40, BigInt(centralSize), true)
    view.setBigUint64(48, BigInt(centralOffset), true)
  }))
  push(record(20, (view) => {
    view.setUint32(0, 0x07064b50, true)
    view.setBigUint64(8, BigInt(zip64Offset), true)
    view.setUint32(16, 1, true)
  }))
  push(record(22, (view) => {
    view.setUint32(0, 0x06054b50, true)
    view.setUint16(8, 0xffff, true)
    view.setUint16(10, 0xffff, true)
    view.setUint32(12, 0xffffffff, true)
    view.setUint32(16, 0xffffffff, true)
  }))

  const archive = new Uint8Array(offset)
  let cursor = 0
  for (const part of parts) {
    archive.set(part, cursor)
    cursor += part.byteLength
  }

  return archive
}

describe("upload-file", () => {
  it("recognizes supported assembly extensions", () => {
    expect(isSupportedAssemblyFileName("Example.DLL")).toBe(true)
    expect(isSupportedAssemblyFileName("Example.netmodule")).toBe(true)
    expect(isSupportedAssemblyFileName("Example.zip")).toBe(false)
  })

  it("recognizes zip archives", () => {
    expect(isZipArchiveFileName("mods.zip")).toBe(true)
    expect(isZipArchiveFileName("mods.dll")).toBe(false)
  })

  it("passes direct assembly uploads through without reading them", async () => {
    const file = createFile(new Uint8Array([1, 2, 3, 4]), "test.dll")

    const resolvedFile = await resolveUploadFile(file, 1024)

    expect(resolvedFile.fileName).toBe("test.dll")
    expect(resolvedFile.extractedFromArchive).toBe(false)
    expect(resolvedFile.source).toBe(file)
  })

  it("extracts the first supported assembly from a zip archive", async () => {
    const file = createArchiveFile({
      "docs/readme.txt": strToU8("hello"),
      "plugins/TestMod.dll": new Uint8Array([77, 90, 0, 1]),
    })

    const resolvedFile = await resolveUploadFile(file, 1024)

    expect(resolvedFile.fileName).toBe("TestMod.dll")
    expect(resolvedFile.extractedFromArchive).toBe(true)
    expect(await sourceBytes(resolvedFile.source)).toEqual([77, 90, 0, 1])
  })

  it("inflates deflated assembly entries", async () => {
    const payload = new Uint8Array(64 * 1024).map((_, index) => index % 7)
    const file = createFile(zipSync({ "Mods/Big.dll": [payload, { level: 9 }] }), "big.zip")

    const resolvedFile = await resolveUploadFile(file, 1024 * 1024)

    expect(file.size).toBeLessThan(payload.byteLength)
    expect(await sourceBytes(resolvedFile.source)).toEqual(Array.from(payload))
  })

  it("reads stored assembly entries from ZIP64 archives", async () => {
    const file = createFile(createZip64Archive("Mods/Large.dll", new Uint8Array([9, 8, 7])), "large.zip")

    const resolvedFile = await resolveUploadFile(file, 1024)

    expect(resolvedFile.fileName).toBe("Large.dll")
    expect(await sourceBytes(resolvedFile.source)).toEqual([9, 8, 7])
  })

  it("prefers dll entries when the archive contains multiple assemblies", async () => {
    const file = createArchiveFile({
      "plugins/Launcher.exe": new Uint8Array([1]),
      "plugins/Main.dll": new Uint8Array([2]),
    })

    const resolvedFile = await resolveUploadFile(file, 1024)

    expect(resolvedFile.fileName).toBe("Main.dll")
    expect(await sourceBytes(resolvedFile.source)).toEqual([2])
  })

  it("prefers mod entrypoint assemblies over dependency DLLs", async () => {
    const file = createArchiveFile({
      "AutoTranslator/Config.ini": strToU8("[Service]\nEndpoint=GoogleTranslate"),
      "Mods/XUnity.AutoTranslator.Plugin.MelonMod.dll": new Uint8Array([1, 2, 3]),
      "UserLibs/XUnity.AutoTranslator.Plugin.Core.dll": new Uint8Array(640),
      "UserLibs/Translators/FullNET/Newtonsoft.Json.dll": new Uint8Array(701),
    })

    const resolvedFile = await resolveUploadFile(file, 1024)

    expect(resolvedFile.fileName).toBe("XUnity.AutoTranslator.Plugin.MelonMod.dll")
    expect(await sourceBytes(resolvedFile.source)).toEqual([1, 2, 3])
  })

  it("resolves all supported assemblies from a zip archive in scan order", async () => {
    const file = createArchiveFile({
      "Mods/Main.dll": new Uint8Array([1]),
      "UserLibs/Helper.dll": new Uint8Array([2]),
      "UserLibs/Translators/FullNET/Newtonsoft.Json.dll": new Uint8Array([3]),
    })

    const resolvedFiles = await resolveUploadFiles(file, 1024)

    expect(resolvedFiles.map((entry) => entry.fileName)).toEqual([
      "Main.dll",
      "Helper.dll",
      "Newtonsoft.Json.dll",
    ])
  })

  it("throws when a zip archive does not contain a supported assembly", async () => {
    const file = createArchiveFile({
      "docs/readme.txt": strToU8("hello"),
    })

    await expect(resolveUploadFile(file, 1024)).rejects.toThrow(
      "This .zip archive does not contain a supported .NET assembly",
    )
  })

  it("throws when the extracted assembly exceeds the max size", async () => {
    const file = createArchiveFile({
      "plugins/Large.dll": new Uint8Array(2048),
    })

    await expect(resolveUploadFile(file, 1024)).rejects.toThrow(
      "The extracted assembly exceeds the browser scan size limit",
    )
  })

  it("rejects files that are not zip archives", async () => {
    const file = createFile(strToU8("not a zip archive at all, just text"), "fake.zip")

    await expect(resolveUploadFile(file, 1024)).rejects.toThrow("Failed to read the .zip archive")
  })

  it("throws for unsupported file types", async () => {
    const file = createFile(strToU8("hello"), "notes.txt")

    await expect(resolveUploadFile(file, 1024)).rejects.toThrow(
      "Please upload a .NET assembly (.dll, .exe, or .netmodule) or a .zip archive containing one",
    )
  })
})
