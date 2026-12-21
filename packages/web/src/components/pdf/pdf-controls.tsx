import { useState, type KeyboardEvent } from "react"
import { ChevronDown, ChevronUp, ZoomFit, ZoomIn, ZoomOut } from "@/components/ui/icon"
import { CONTROL_BUTTON } from "@/components/ui/image-viewer"
import { MAX_ZOOM, MIN_ZOOM, clampPage } from "@/lib/pdf/page-geometry"

interface PdfControlsProps {
  /** 1-based. */
  page: number
  total: number
  zoom: number
  onGoTo: (page: number) => void
  onZoom: (direction: -1 | 1) => void
  onFit: () => void
}

/**
 * The page number, editable: typing a number and pressing Enter goes to that page (a number past either end goes to the
 * first or last), Escape drops what was typed, and leaving the field puts the current page back.
 */
function PageField({ page, total, onGoTo }: Pick<PdfControlsProps, "page" | "total" | "onGoTo">) {
  const [draft, setDraft] = useState<string | null>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation()
      setDraft(null)
      event.currentTarget.blur()
    } else if (event.key === "Enter") {
      const target = clampPage(draft ?? page, total)
      if (target !== null) onGoTo(target)
      setDraft(null)
    }
  }
  return (
    <span className="flex flex-none items-center gap-1 px-1 text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">
      <input
        data-testid="gateway-file-pdf-page-input"
        aria-label="Page number"
        inputMode="numeric"
        value={draft ?? String(page)}
        size={Math.max(2, String(total).length)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => setDraft(null)}
        onKeyDown={onKeyDown}
        className="focus-outline h-8 rounded-[var(--radius-sm)] border border-[var(--separator)] bg-transparent px-1 text-center text-[var(--text-primary)] outline-none"
      />
      <span aria-hidden>/ {total}</span>
      <span className="sr-only">of {total}</span>
    </span>
  )
}

/** The bar under the pages, in the image viewer's style: previous and next page, the page number, and the zoom. */
export function PdfControls({ page, total, zoom, onGoTo, onZoom, onFit }: PdfControlsProps) {
  return (
    <div role="toolbar" aria-label="PDF controls" data-testid="gateway-file-pdf-controls" className="mx-auto my-1 flex w-fit max-w-full flex-none items-center gap-0.5 pb-[env(safe-area-inset-bottom)]">
      <button type="button" data-testid="gateway-file-pdf-prev" aria-label="Previous page" title="Previous page" disabled={page <= 1} onClick={() => onGoTo(page - 1)} className={CONTROL_BUTTON}>
        <ChevronUp size={16} aria-hidden />
      </button>
      <PageField page={page} total={total} onGoTo={onGoTo} />
      <button type="button" data-testid="gateway-file-pdf-next" aria-label="Next page" title="Next page" disabled={page >= total} onClick={() => onGoTo(page + 1)} className={CONTROL_BUTTON}>
        <ChevronDown size={16} aria-hidden />
      </button>
      <button type="button" data-testid="gateway-file-pdf-zoom-out" aria-label="Zoom out" title="Zoom out" disabled={zoom <= MIN_ZOOM + 1e-6} onClick={() => onZoom(-1)} className={CONTROL_BUTTON}>
        <ZoomOut size={16} aria-hidden />
      </button>
      <span data-testid="gateway-file-pdf-zoom" aria-label="Zoom" className="w-11 flex-none text-center text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">{Math.round(zoom * 100)}%</span>
      <button type="button" data-testid="gateway-file-pdf-zoom-in" aria-label="Zoom in" title="Zoom in" disabled={zoom >= MAX_ZOOM - 1e-6} onClick={() => onZoom(1)} className={CONTROL_BUTTON}>
        <ZoomIn size={16} aria-hidden />
      </button>
      <button type="button" data-testid="gateway-file-pdf-zoom-fit" aria-label="Fit width" title="Fit width" disabled={Math.abs(zoom - 1) < 1e-6} onClick={onFit} className={CONTROL_BUTTON}>
        <ZoomFit size={16} aria-hidden />
      </button>
    </div>
  )
}
