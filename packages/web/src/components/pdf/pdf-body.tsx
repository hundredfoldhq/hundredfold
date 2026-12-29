import { useState, type ReactNode } from "react"
import { PdfViewer } from "@/components/pdf/pdf-viewer"
import { usePdfDocument } from "@/components/pdf/use-pdf-document"
import { isCancellation, pdfFailureOf, type PdfFailure } from "@/lib/pdf/pdf-failure"
import type { RangeSupport } from "@/lib/gateway-file-probe"
import type { GatewayFileRef } from "@/lib/gateway-file"

function PdfLoading() {
  return (
    <div role="status" data-testid="gateway-file-pdf-loading" className="absolute inset-0 grid place-items-center bg-[var(--bg)]">
      <div className="flex items-center gap-2 text-[length:var(--text-body)] text-[var(--text-tertiary)]">
        <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-[var(--fill-tertiary)] border-t-[var(--accent)]" />
        Loading PDF…
      </div>
    </div>
  )
}

/**
 * A PDF the probe settled on: opened by range reads, drawn page by page. Whatever stops it (a password, a file that is
 * not a PDF, a size past what can be read here, the network) is `renderFailure`, the file card with the reason and
 * Save; only a network failure offers Retry. Until the first page is drawn it says it is loading.
 */
export function PdfBody({ file, size, ranges, renderFailure }: {
  file: GatewayFileRef
  size: number | null
  ranges: RangeSupport
  renderFailure: (failure: PdfFailure, retry?: () => void) => ReactNode
}) {
  const [attempt, setAttempt] = useState(0)
  const { state, fail } = usePdfDocument({ url: file.url, size, ranges }, attempt)
  const [drawn, setDrawn] = useState<unknown>(null)
  if (state.status === "failed") return renderFailure(state.failure, state.failure.kind === "network" ? () => setAttempt((count) => count + 1) : undefined)
  const doc = state.status === "ready" ? state.doc : null
  return (
    <div data-testid="gateway-file-pdf" className="relative flex min-h-0 flex-1 flex-col">
      {doc && (
        <PdfViewer
          key={`${file.url}#${attempt}`}
          doc={doc}
          name={file.name}
          onFirstDrawn={() => setDrawn(doc)}
          onPageError={(index, error) => { if (index === 0 && !isCancellation(error)) fail(pdfFailureOf(error)) }}
        />
      )}
      {drawn !== doc || !doc ? <PdfLoading /> : null}
    </div>
  )
}
