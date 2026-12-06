// @vitest-environment jsdom

import { act } from "react"
import { screen } from "@testing-library/dom"
import { afterEach, describe, expect, it } from "vitest"
import { createRoot, type Root } from "react-dom/client"

import AttestationSourceProvenance from "@/components/attestations/AttestationSourceProvenance"
import { describeRef, posixShellLiteral, powerShellLiteral, workflowPath } from "@/lib/attestation-view"
import type { PublicAttestationSourceProvenance } from "@/types/attestation"

const mountedRoots: Array<{ container: HTMLDivElement; root: Root }> = []
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const provenance: PublicAttestationSourceProvenance = {
  provider: "github-actions",
  repository: "example-org/example-mod",
  repositoryId: "123456789",
  repositoryVisibility: "public",
  commitSha: "0123456789abcdef0123456789abcdef01234567",
  ref: "refs/tags/v1.2.3",
  eventName: "push",
  workflowRef: "example-org/example-mod/.github/workflows/release.yml@refs/tags/v1.2.3",
  jobWorkflowRef: "example-org/example-mod/.github/workflows/mlvscan-attestation.yml@refs/tags/v1.2.3",
  runId: "555000111",
  runAttempt: "1",
  runnerEnvironment: "github-hosted",
  issuedAt: "2026-12-05T10:00:00.000Z",
  verifiedAt: "2026-12-05T10:00:01.000Z",
  commitUrl: "https://github.com/example-org/example-mod/tree/0123456789abcdef0123456789abcdef01234567",
  runUrl: "https://github.com/example-org/example-mod/actions/runs/555000111/attempts/1",
  workflowUrl:
    "https://github.com/example-org/example-mod/blob/0123456789abcdef0123456789abcdef01234567/.github/workflows/mlvscan-attestation.yml",
  mismatchReason: null,
}

function render(value: PublicAttestationSourceProvenance) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push({ container, root })
  act(() => {
    root.render(
      <AttestationSourceProvenance provenance={value} fileName="Example Mod.dll" contentHash={"ab".repeat(32)} />,
    )
  })
}

afterEach(() => {
  for (const { container, root } of mountedRoots.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
})

describe("AttestationSourceProvenance", () => {
  it("links the signed repository, commit, workflow, and run", () => {
    render(provenance)

    expect(screen.getByText("Commit 0123456")).toBeTruthy()
    expect(screen.getByText("tag v1.2.3")).toBeTruthy()
    expect(screen.getByText(".github/workflows/mlvscan-attestation.yml").closest("a")?.getAttribute("href"))
      .toBe(provenance.workflowUrl)
    expect(screen.getByText("555000111").closest("a")?.getAttribute("href")).toBe(provenance.runUrl)
    expect(screen.getByText("Get-FileHash -LiteralPath 'Example Mod.dll' -Algorithm SHA256")).toBeTruthy()
    expect(screen.getByText("sha256sum -- 'Example Mod.dll'")).toBeTruthy()
    expect(screen.queryByText(/self-hosted runner/)).toBeNull()
  })

  it("explains a declared URL mismatch and self-hosted runners", () => {
    render({
      ...provenance,
      runnerEnvironment: "self-hosted",
      mismatchReason: "The declared source URL points at someone-else/example-mod.",
    })

    expect(screen.getByText("Declared URL does not match")).toBeTruthy()
    expect(screen.getByText(/points at someone-else\/example-mod/)).toBeTruthy()
    expect(screen.getByText("Self-hosted")).toBeTruthy()
    expect(screen.getByText(/self-hosted runner, which GitHub does not operate/)).toBeTruthy()
  })

  it("quotes publisher-controlled filenames so copied commands cannot run embedded syntax", () => {
    expect(powerShellLiteral("$(Remove-Item x).dll")).toBe("'$(Remove-Item x).dll'")
    expect(powerShellLiteral("it's.dll")).toBe("'it''s.dll'")
    expect(powerShellLiteral("it’s.dll")).toBe("'it’’s.dll'")
    expect(posixShellLiteral("$(printf injected)&x.dll")).toBe("'$(printf injected)&x.dll'")
    expect(posixShellLiteral("it's.dll")).toBe("'it'\\''s.dll'")
  })

  it("formats refs and workflow paths", () => {
    expect(describeRef("refs/heads/stable")).toBe("branch stable")
    expect(describeRef("refs/pull/12/merge")).toBe("pull request 12")
    expect(workflowPath({ ...provenance, jobWorkflowRef: null })).toBe(".github/workflows/release.yml")
  })
})
