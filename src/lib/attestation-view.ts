import type {
  PublicAttestationSourceProvenance,
  PublicationStatus,
  SourceBindingStatus,
  ThreatDispositionClassification,
  VerificationTier,
} from "@/types/attestation"

export type AttestationTone = "clean" | "suspicious" | "threat" | "revoked"

export function getAttestationTone(
  classification: ThreatDispositionClassification,
  publicationStatus: PublicationStatus,
): AttestationTone {
  if (publicationStatus === "revoked") return "revoked"
  if (classification === "KnownThreat") return "threat"
  if (classification === "Suspicious") return "suspicious"
  return "clean"
}

export function getAttestationVerdictLabel(
  classification: ThreatDispositionClassification,
  publicationStatus: PublicationStatus,
): string {
  if (publicationStatus === "revoked") return "Attestation revoked"
  if (classification === "KnownThreat") return "Known threat"
  if (classification === "Suspicious") return "Suspicious"
  return "No known threats detected"
}

export function getSourceBindingLabel(status: SourceBindingStatus): string {
  switch (status) {
    case "declared":
      return "Publisher-declared source URL"
    case "verified":
      return "Verified GitHub source"
    case "stale":
      return "Source stale"
    case "failed":
      return "Source mismatch"
    case "none":
    default:
      return "No bound source"
  }
}

export function getVerificationTierLabel(tier: VerificationTier): string {
  return tier === "source_verified" ? "Source-verified scan" : "Self-submitted scan"
}

export function getVerificationTierDescription(tier: VerificationTier): string {
  return tier === "source_verified"
    ? "MLVScan matched these exact bytes to the declared source at verification time."
    : "This trust signal applies only to the exact SHA-256 listed on the attestation."
}

export function shortenHash(hash: string): string {
  if (hash.length <= 24) return hash
  return `${hash.slice(0, 14)}...${hash.slice(-10)}`
}

/** Readable form of a Git ref from signed provenance, e.g. "tag v1.2.3". */
export function describeRef(ref: string): string {
  if (ref.startsWith("refs/tags/")) return `tag ${ref.slice("refs/tags/".length)}`
  if (ref.startsWith("refs/heads/")) return `branch ${ref.slice("refs/heads/".length)}`
  if (ref.startsWith("refs/pull/")) return `pull request ${ref.slice("refs/pull/".length).replace(/\/merge$/, "")}`
  return ref
}

/** Workflow file path inside the repository; prefers the reusable workflow that ran the job. */
export function workflowPath(provenance: PublicAttestationSourceProvenance): string {
  const ref = provenance.jobWorkflowRef ?? provenance.workflowRef
  const path = ref.split("@")[0] ?? ref
  return path.split("/").slice(2).join("/") || path
}

/**
 * Single-quoted PowerShell literal. PowerShell also treats typographic single quotes as quote
 * characters, so each one is doubled like an ASCII quote.
 */
export function powerShellLiteral(value: string): string {
  return `'${value.replace(/['‘’‚‛]/g, "$&$&")}'`
}

/** Single-quoted POSIX shell literal; nothing inside is expanded. */
export function posixShellLiteral(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}
