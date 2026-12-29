/**
 * Why a PDF is not shown, as the file card says it. `network` is the only one a retry can mend; the others are a fact
 * about the file (or about this app's limits), so the card offers Save and nothing to try again.
 */
export type PdfFailureKind = "password" | "unreadable" | "too-large" | "network"

export interface PdfFailure {
  kind: PdfFailureKind
  reason: string
}

const REASONS: Readonly<Record<PdfFailureKind, string>> = {
  password: "This PDF is password-protected.",
  unreadable: "This PDF couldn't be read.",
  "too-large": "This PDF is too large to open here.",
  network: "Couldn't load this PDF.",
}

/** What the byte source threw: a failure that already knows its kind. */
export class PdfSourceError extends Error {
  constructor(readonly kind: PdfFailureKind, detail?: string) {
    super(detail ?? REASONS[kind])
    this.name = "PdfSourceError"
  }
}

export const failureOf = (kind: PdfFailureKind): PdfFailure => ({ kind, reason: REASONS[kind] })

/** The failure to show for whatever a load or a render threw. pdf.js names its exceptions; anything unrecognised is an unreadable file. */
export function pdfFailureOf(error: unknown): PdfFailure {
  if (error instanceof PdfSourceError) return failureOf(error.kind)
  return failureOf(error instanceof Error && error.name === "PasswordException" ? "password" : "unreadable")
}

/** Whether `error` is the end of a request or a render that the viewer itself cancelled (a page scrolled away, an unmount). */
export function isCancellation(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ""
  return name === "AbortError" || name === "AbortException" || name === "RenderingCancelledException"
}
