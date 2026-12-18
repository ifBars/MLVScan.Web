/**
 * One size cap shared by the browser scanner and private-review submissions.
 *
 * 5 GB (decimal) stays below R2's 4.995 GiB single-request limit, which the API's final
 * content-addressed copy of a private sample relies on. Keep it equal to the API's
 * `MAX_PRIVATE_UPLOAD_BYTES`.
 */
export const MAX_UPLOAD_BYTES = 5_000_000_000

/** Human-readable form of {@link MAX_UPLOAD_BYTES} for UI copy and errors. */
export const MAX_UPLOAD_LABEL = "5 GB"

/** Formats a byte count with decimal units so it reads consistently with {@link MAX_UPLOAD_LABEL}. */
export const formatByteSize = (bytes: number): string => {
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  }

  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`
  }

  return `${Math.max(1, Math.round(bytes / 1000))} KB`
}
