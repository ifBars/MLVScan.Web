import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

describe("privacy analytics disclosure", () => {
  const privacy = readFileSync("src/content/docs/privacy.mdx", "utf8")

  it("discloses trusted first-party bot attribution without expanding collected identifiers", () => {
    expect(privacy).toMatch(/Last Updated:<\/strong> [A-Z][a-z]+ \d{1,2}, \d{4}/)
    expect(privacy).toContain("<code>mlvscan_bot</code>")
    expect(privacy).toContain("trusted server-side key ownership metadata")
    expect(privacy).toContain("rather than a caller-provided tracking header")
    expect(privacy).toContain("do not include raw account identifiers, API keys, IP addresses")
  })

  it("describes the private server scan of private-review submissions", () => {
    const reporting = readFileSync("src/content/docs/automated-reporting-data-handling.mdx", "utf8")
    for (const page of [privacy, reporting]) {
      expect(page).toContain("privately with the current MLVScan.Core")
      expect(page).toMatch(/never run/)
      expect(page).toMatch(/keeps no (file )?copy/)
      expect(page).toContain("Private scan results follow the same")
    }
    expect(privacy).toContain("<strong className=\"text-white\">Microsoft Azure:</strong>")
  })
})
