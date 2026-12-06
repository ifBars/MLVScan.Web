import type { ReactNode } from "react"
import { ArrowUpRight, GitCommitHorizontal, TriangleAlert } from "lucide-react"

import { describeRef, posixShellLiteral, powerShellLiteral, workflowPath } from "@/lib/attestation-view"
import { cn, formatDate } from "@/lib/utils"
import type { PublicAttestationSourceProvenance } from "@/types/attestation"

interface AttestationSourceProvenanceProps {
  provenance: PublicAttestationSourceProvenance
  fileName: string
  contentHash: string
}

export default function AttestationSourceProvenance({
  provenance,
  fileName,
  contentHash,
}: AttestationSourceProvenanceProps) {
  const shortSha = provenance.commitSha.slice(0, 7)
  const mismatch = provenance.mismatchReason
  const selfHosted = provenance.runnerEnvironment === "self-hosted"
  // The filename comes from the publisher; quote it so copying the command can only hash a file.
  const powerShellCommand = `Get-FileHash -LiteralPath ${powerShellLiteral(fileName)} -Algorithm SHA256`
  const posixCommand = `sha256sum -- ${posixShellLiteral(fileName)}`

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/90">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 px-4 py-4 sm:px-6">
        <div className="min-w-0">
          <p className="dashboard-kicker">Source provenance</p>
          <p className="mt-1 font-display text-xl text-white">
            Uploaded by a GitHub Actions run in{" "}
            <a
              href={`https://github.com/${provenance.repository}`}
              target="_blank"
              rel="noreferrer"
              className="break-all text-primary transition hover:text-primary/80"
            >
              {provenance.repository}
            </a>
          </p>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-400">
            GitHub signed this record when the file was uploaded. The repository, commit, and run
            below come from that signature, not from the publisher.
          </p>
        </div>
        <span
          className={cn(
            "inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-sm font-medium",
            mismatch
              ? "border-amber-600/40 bg-amber-950/50 text-amber-200"
              : "border-emerald-600/40 bg-emerald-950/50 text-emerald-300",
          )}
        >
          <GitCommitHorizontal className="size-4" />
          {mismatch ? "Declared URL does not match" : `Commit ${shortSha}`}
        </span>
      </div>

      {mismatch ? (
        <div className="mx-4 mt-4 flex gap-2 rounded-md border border-amber-600/30 bg-amber-950/30 px-3 py-2.5 text-sm text-amber-100 sm:mx-6">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <p>
            The source URL the publisher declared conflicts with the signed provenance. {mismatch}
          </p>
        </div>
      ) : null}

      <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
          <ProvenanceRow label="Repository">
            <ExternalLink href={`https://github.com/${provenance.repository}`}>
              {provenance.repository}
            </ExternalLink>
            {provenance.repositoryVisibility ? (
              <span className="ml-2 text-slate-500">{provenance.repositoryVisibility}</span>
            ) : null}
          </ProvenanceRow>
          <ProvenanceRow label="Commit">
            <ExternalLink href={provenance.commitUrl} mono>
              {provenance.commitSha}
            </ExternalLink>
          </ProvenanceRow>
          <ProvenanceRow label="Triggered by">
            <span className="text-slate-200">
              {describeRef(provenance.ref)}
              {provenance.eventName ? <span className="text-slate-500"> ({provenance.eventName})</span> : null}
            </span>
          </ProvenanceRow>
          <ProvenanceRow label="Workflow">
            {provenance.workflowUrl ? (
              <ExternalLink href={provenance.workflowUrl} mono>
                {workflowPath(provenance)}
              </ExternalLink>
            ) : (
              <span className="break-all font-mono text-xs text-slate-200">{workflowPath(provenance)}</span>
            )}
          </ProvenanceRow>
          <ProvenanceRow label="Run">
            <ExternalLink href={provenance.runUrl}>
              {provenance.runId}
              {provenance.runAttempt && provenance.runAttempt !== "1" ? `, attempt ${provenance.runAttempt}` : ""}
            </ExternalLink>
          </ProvenanceRow>
          <ProvenanceRow label="Runner">
            <span className={cn(selfHosted ? "text-amber-200" : "text-slate-200")}>
              {selfHosted ? "Self-hosted" : provenance.runnerEnvironment === "github-hosted" ? "GitHub-hosted" : "Not reported"}
            </span>
          </ProvenanceRow>
          <ProvenanceRow label="Signed">
            <span className="text-slate-200">{formatDate(provenance.issuedAt)}</span>
          </ProvenanceRow>
        </dl>

        <div className="space-y-3 text-sm leading-6 text-slate-300">
          <p className="font-medium text-white">Check it yourself</p>
          <ol className="list-decimal space-y-3 pl-5 marker:text-slate-500">
            <li>
              Hash the file you downloaded. It should match{" "}
              <span className="break-all font-mono text-xs text-slate-200">{contentHash}</span>.
              <code className="mt-1.5 block overflow-x-auto rounded-md border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200">
                {powerShellCommand}
              </code>
              <span className="text-xs text-slate-500">
                On Linux or macOS: <code className="font-mono">{posixCommand}</code>
              </span>
            </li>
            <li>
              Open the{" "}
              {provenance.workflowUrl ? (
                <ExternalLink href={provenance.workflowUrl}>workflow file at the recorded revision</ExternalLink>
              ) : (
                "workflow file at the recorded revision"
              )}
              . Check that it builds from the repository and uploads its own build output, not a
              file fetched from somewhere else.
            </li>
            <li>
              Open the <ExternalLink href={provenance.runUrl}>workflow run</ExternalLink> to read its
              build logs, while GitHub still keeps them.
            </li>
          </ol>
          <p className="text-xs leading-5 text-slate-500">
            This shows where the upload came from. It does not prove the source code is safe, and it
            does not mean MLVScan rebuilt the file to confirm the bytes.
            {selfHosted
              ? " This run used a self-hosted runner, which GitHub does not operate, so the build machine is under the publisher's control."
              : null}
          </p>
        </div>
      </div>
    </div>
  )
}

function ProvenanceRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="pt-0.5 text-[0.62rem] uppercase tracking-[0.14em] text-slate-500">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  )
}

function ExternalLink({
  href,
  mono = false,
  children,
}: {
  href: string
  mono?: boolean
  children: ReactNode
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "inline-flex max-w-full items-baseline gap-1 break-all text-primary transition hover:text-primary/80",
        mono && "font-mono text-xs",
      )}
    >
      <span className="break-all">{children}</span>
      <ArrowUpRight className="size-3 shrink-0 self-center" />
    </a>
  )
}
