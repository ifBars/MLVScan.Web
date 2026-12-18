// @vitest-environment jsdom

import { submitPrivateReview } from "@/lib/private-review"
import { zipSync } from "fflate"
import { act } from "react"
import { fireEvent, screen } from "@testing-library/dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"

import type { ScanResult } from "@/types/mlvscan"
import ScanUploader from "@/components/scan/ScanUploader"
import { combineScanResults } from "@/lib/scan-result-aggregation"
import { scanAssemblyInWorker, type ScanProgress } from "@/lib/scanner"
import { ScannerUnavailableError } from "@/lib/scanner-guard"
import { BrowserMemoryError } from "@/lib/blob-bytes"

vi.mock("@/lib/private-review", async importOriginal => ({ ...(await importOriginal<typeof import("@/lib/private-review")>()), submitPrivateReview: vi.fn() }))

vi.mock("@/lib/scanner", async () => {
  const guard = await import("@/lib/scanner-guard")
  return { scanAssemblyInWorker: vi.fn(), isScannerUnavailableError: guard.isScannerUnavailableError }
})

vi.mock("@/lib/browser-scan-attestation-handoff", () => ({
  saveBrowserScanAttestationHandoff: vi.fn(),
}))

vi.mock("@/lib/partner-dashboard-routes", () => ({
  getPartnerDashboardPath: () => "/dashboard/publish",
}))

vi.mock("@/components/results/ScanReport", () => ({
  default: () => <div data-testid="scan-report">Scan report</div>,
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

const mountedRoots: Array<{ container: HTMLDivElement; root: Root }> = []
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let currentPerformanceNow = 0

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve
  })

  return { promise, resolve }
}

const createScanResult = (fileName: string): ScanResult => ({
  schemaVersion: "1.4.0",
  metadata: {
    coreVersion: "1.0.0",
    platformVersion: "1.0.0",
    timestamp: new Date().toISOString(),
    scanMode: "detailed",
    platform: "wasm",
    scannerVersion: "1.0.0",
  },
  input: {
    fileName,
    sizeBytes: 128,
    sha256Hash: "abc",
  },
  summary: {
    totalFindings: 0,
    countBySeverity: {},
    triggeredRules: [],
  },
  analysisCompleteness: {
    status: "Complete",
    isComplete: true,
    reviewRecommended: false,
    reasons: [],
  },
  findings: [],
  threatFamilies: null,
  disposition: {
    classification: "Clean",
    headline: "No known threats detected",
    summary: "No retained malicious verdict was produced.",
    blockingRecommended: false,
    primaryThreatFamilyId: null,
    relatedFindingIds: [],
  },
})

const createFinding = (id: string, visibility: "Default" | "Advanced" = "Default") => ({
  id,
  ruleId: "DllImportRule",
  description: "Detected diagnostic native import",
  severity: "Medium" as const,
  location: "Harmony.Patch",
  codeSnippet: null,
  riskScore: null,
  callChainId: null,
  dataFlowChainId: null,
  developerGuidance: null,
  callChain: null,
  dataFlowChain: null,
  visibility,
})

const renderScanUploader = () => {
  const container = document.createElement("div")
  document.body.appendChild(container)

  const root = createRoot(container)
  mountedRoots.push({ container, root })

  act(() => {
    root.render(
      <MemoryRouter>
        <ScanUploader />
      </MemoryRouter>,
    )
  })
}

const flushAsyncWork = async () => {
  await act(async () => {
    await Promise.resolve()
  })
}

const getProgressLabel = (text: string) =>
  screen.getByText((_, element) => element?.textContent === text)

const getProgressFill = () => screen.getByTestId("scan-progress-fill") as HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  currentPerformanceNow = 0
  vi.spyOn(performance, "now").mockImplementation(() => currentPerformanceNow)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()

  for (const { container, root } of mountedRoots.splice(0)) {
    act(() => {
      root.unmount()
    })
    container.remove()
  }

  document.body.innerHTML = ""
})

describe("ScanUploader", () => {
  it("separates managed and native coverage in either package order", () => {
    const managed = createScanResult("Mod.dll")
    const native: ScanResult = {
      ...createScanResult("Library.dll"),
      analysisCompleteness: { status: "NotApplicable", isComplete: false, reviewRecommended: false, reasons: [] },
      disposition: { ...managed.disposition!, classification: "NotApplicable", blockingRecommended: false },
    }
    for (const entries of [[managed, native], [native, managed]]) {
      const result = combineScanResults("Mod.zip", entries)
      expect(result.disposition?.classification).toBe("Clean")
      expect(result.disposition?.summary).toContain("Library.dll")
      expect(result.analysisCompleteness.isComplete).toBe(true)
      expect(result.input.sha256Hash).toBeUndefined()
      expect(result.assembly).toBeNull()
    }
    const outside = combineScanResults("Native.zip", [native, native])
    expect(outside.disposition?.classification).toBe("NotApplicable")
    expect(outside.analysisCompleteness.reviewRecommended).toBe(false)
  })

  it("keeps package scans clean when child findings are advanced diagnostics only", () => {
    const packageResult = combineScanResults("ModLib.zip", [
      createScanResult("ModLib.Definitions.dll"),
      createScanResult("ModLib.dll"),
      {
        ...createScanResult("0Harmony.dll"),
        summary: {
          totalFindings: 21,
          countBySeverity: {
            High: 4,
            Medium: 16,
            Low: 1,
          },
          triggeredRules: ["DllImportRule", "AssemblyDynamicLoadRule", "ReflectionRule", "ProcessStartRule"],
        },
        findings: Array.from({ length: 21 }, (_, index) => createFinding(`advanced-${index}`, "Advanced")),
      },
      createScanResult("ModLib.Patches.dll"),
    ])

    expect(packageResult.disposition?.classification).toBe("Clean")
    expect(packageResult.disposition?.blockingRecommended).toBe(false)
    expect(packageResult.disposition?.relatedFindingIds).toEqual([])
    expect(packageResult.summary.totalFindings).toBe(21)
    expect(packageResult.findings).toHaveLength(21)
  })

  it("marks package scans suspicious when a child disposition is suspicious", () => {
    const packageResult = combineScanResults("LegacyPackage.zip", [
      createScanResult("CleanDependency.dll"),
      {
        ...createScanResult("SuspiciousMod.dll"),
        disposition: {
          classification: "Suspicious",
          headline: "Suspicious behavior detected",
          summary: "Core retained correlated suspicious behavior.",
          blockingRecommended: true,
          primaryThreatFamilyId: null,
          relatedFindingIds: ["retained-process-start"],
        },
        summary: {
          totalFindings: 1,
          countBySeverity: {
            High: 1,
          },
          triggeredRules: ["ProcessStartRule"],
        },
        findings: [
          {
            ...createFinding("retained-process-start"),
            visibility: undefined,
          },
        ],
      },
    ])

    expect(packageResult.disposition?.classification).toBe("Suspicious")
    expect(packageResult.disposition?.blockingRecommended).toBe(true)
    expect(packageResult.disposition?.relatedFindingIds).toEqual(["retained-process-start"])
  })

  it("updates the visible scan percentage and progress bar from scanner progress events", async () => {
    const deferredScan = createDeferred<ScanResult>()
    let progressCallback: ((progress: ScanProgress) => void) | undefined
    vi.mocked(scanAssemblyInWorker).mockImplementation((_fileBytes, _fileName, onProgress) => {
      progressCallback = onProgress
      return deferredScan.promise
    })
    renderScanUploader()

    const fileInput = document.querySelector('input[type="file"]')
    expect(fileInput).toBeInstanceOf(HTMLInputElement)

    const file = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00])], "SlowMod.dll", {
      type: "application/octet-stream",
    })

    await act(async () => {
      fireEvent.change(fileInput as HTMLInputElement, {
        target: {
          files: [file],
        },
      })
    })
    await flushAsyncWork()

    act(() => {
      vi.advanceTimersByTime(16)
    })
    await flushAsyncWork()

    expect(screen.getByText("Analyzing Code")).toBeTruthy()
    expect(getProgressLabel("1% Complete")).toBeTruthy()
    expect(getProgressFill().style.width).toBe("1%")

    act(() => {
      vi.advanceTimersByTime(16)
    })
    await flushAsyncWork()
    // The original File is handed to the worker as-is; the page never copies its bytes.
    expect(scanAssemblyInWorker).toHaveBeenCalledWith(file, "SlowMod.dll", expect.any(Function))
    expect(progressCallback).toBeTypeOf("function")

    act(() => {
      currentPerformanceNow = 12_000
      vi.advanceTimersByTime(12_000)
    })
    expect(getProgressLabel("1% Complete")).toBeTruthy()
    expect(getProgressFill().style.width).toBe("1%")

    act(() => {
      progressCallback?.({
        phase: "ScanType",
        completedUnits: 47,
        totalUnits: 100,
        percentage: 47,
        currentItem: "SlowMod.Main",
      })
    })
    expect(getProgressLabel("47% Complete")).toBeTruthy()
    expect(getProgressFill().style.width).toBe("47%")

    act(() => {
      progressCallback?.({
        phase: "AnalyzeMethodDataFlow",
        completedUnits: 90,
        totalUnits: 100,
        percentage: 90,
        currentItem: "System.Void SlowMod.Main::Run()",
      })
    })
    expect(getProgressLabel("90% Complete")).toBeTruthy()
    expect(getProgressFill().style.width).toBe("90%")

    act(() => {
      progressCallback?.({
        phase: "PostAnalysisRefine",
        completedUnits: 94,
        totalUnits: 100,
        percentage: 94,
        currentItem: "ProcessStartRule",
      })
    })
    expect(getProgressLabel("94% Complete")).toBeTruthy()
    expect(getProgressFill().style.width).toBe("94%")
    expect(screen.queryByText((_, element) => element?.textContent === "100% Complete")).toBeNull()
    expect(screen.queryByTestId("scan-report")).toBeNull()

    await act(async () => {
      deferredScan.resolve(createScanResult("SlowMod.dll"))
      await deferredScan.promise
    })
    act(() => {
      vi.advanceTimersByTime(16)
    })
    await flushAsyncWork()

    expect(screen.getByTestId("scan-report")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Submit this sample" })).toBeNull()
  })

  it.each([["Suspicious", "ReviewMe.dll"], ["KnownThreat", "ReviewMe.dll"], ["ManualReviewRequired", "ReviewMe.dll"], ["Suspicious", "ReviewMe.zip"]] as const)("offers explicit private submission for %s in %s without reselecting the file", async (classification, fileName) => {
    const result = createScanResult("ReviewMe.dll")
    result.disposition!.classification = classification
    vi.mocked(scanAssemblyInWorker).mockResolvedValue(result)
    vi.mocked(submitPrivateReview).mockResolvedValue("12345678-1234-4234-8234-123456789012")
    renderScanUploader()
    const bytes = fileName.endsWith(".zip") ? zipSync({ "ReviewMe.dll": new Uint8Array([0x4d, 0x5a]), "unscanned.txt": new TextEncoder().encode("private archive note") }) : new Uint8Array([0x4d, 0x5a])
    const file = new File([new Uint8Array(bytes)], fileName)
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array(bytes).buffer })
    await act(async () => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } }) })
    for (let i = 0; i < 8; i++) { await act(async () => { vi.advanceTimersByTime(16) }); await flushAsyncWork() }
    expect(screen.getByTestId("scan-report")).toBeTruthy()
    expect(submitPrivateReview).not.toHaveBeenCalled()
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Submit this sample" })) })
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(screen.getByText(fileName)).toBeTruthy()
    if (fileName.endsWith(".zip")) expect(screen.getByText(/The entire archive will be sent/)).toBeTruthy()
    expect((screen.getByRole("button", { name: "Submit for private review" }) as HTMLButtonElement).disabled).toBe(true)
    expect(submitPrivateReview).not.toHaveBeenCalled()
    act(() => { fireEvent.click(screen.getByRole("checkbox")) })
    await act(async () => { fireEvent.submit(document.querySelector('form')!) })
    expect(submitPrivateReview).toHaveBeenCalledWith(expect.objectContaining({ file, consent: true, kind: 'unsure' }), expect.any(Function))
    expect(screen.getByText("Submitted for private review")).toBeTruthy()
  })

  it("shows a clear oversized-file indicator instead of starting a scan", async () => {
    renderScanUploader()

    const fileInput = document.querySelector('input[type="file"]')
    expect(fileInput).toBeInstanceOf(HTMLInputElement)

    const file = new File([new Uint8Array([0x4d])], "HugeMod.dll", {
      type: "application/octet-stream",
    })
    Object.defineProperty(file, "size", {
      value: 5_000_000_001,
    })

    await act(async () => {
      fireEvent.change(fileInput as HTMLInputElement, {
        target: {
          files: [file],
        },
      })
    })

    expect(screen.getByText("File Too Large")).toBeTruthy()
    expect(screen.getByText(/Browser scans support files up to 5 GB/)).toBeTruthy()
    expect(screen.getByText(/scan the file locally with MLVScan\.DevCLI/)).toBeTruthy()
    expect(scanAssemblyInWorker).not.toHaveBeenCalled()
  })

  it("offers private review when the browser runs out of memory for a file within the cap", async () => {
    vi.mocked(scanAssemblyInWorker).mockRejectedValue(new BrowserMemoryError(new RangeError("Array buffer allocation failed")))
    renderScanUploader()

    const file = new File([new Uint8Array([0x4d, 0x5a])], "AssetHeavy.dll")
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } })
    })
    for (let i = 0; i < 4; i++) { await act(async () => { vi.advanceTimersByTime(16) }); await flushAsyncWork() }

    expect(screen.getByText("File Too Large")).toBeTruthy()
    expect(screen.getByText(/too large for your browser to scan in memory/)).toBeTruthy()
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Submit for private review" })) })
    expect(screen.getByText("AssetHeavy.dll")).toBeTruthy()
  })

  it("shows that the file was not scanned when the scanner is unavailable", async () => {
    vi.mocked(scanAssemblyInWorker).mockRejectedValue(new ScannerUnavailableError(new Error("integrity mismatch")))
    renderScanUploader()

    const bytes = new Uint8Array([0x4d, 0x5a])
    const file = new File([bytes], "SomeMod.dll", { type: "application/octet-stream" })
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array(bytes).buffer })
    await act(async () => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } }) })
    for (let i = 0; i < 8; i++) { await act(async () => { vi.advanceTimersByTime(16) }); await flushAsyncWork() }

    expect(screen.getByText("Scanner Unavailable: File Not Scanned")).toBeTruthy()
    expect(screen.getByText(/this file was not scanned/i)).toBeTruthy()
    expect(screen.getByText(/Do not treat this file as safe/)).toBeTruthy()
    expect(screen.getByRole("button", { name: "Reload Page" })).toBeTruthy()
    expect(screen.queryByTestId("scan-report")).toBeNull()
  })
})
