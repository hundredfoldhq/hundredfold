import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react"
import { ArrowLeft, ChevronLeft, ChevronRight, Download } from "@/components/ui/icon"
import { ImageViewer, ImageZoomControls, preloadImageViewer, type ImageViewerHandle, type Swipe } from "@/components/ui/image-viewer"
import { MarkdownView, SyntaxHighlighter, oneDark, oneLight } from "@/components/markdown-view"
import { VideoPlayer } from "@/components/ui/video-player"
import { PdfBody } from "@/components/pdf/pdf-body"
import type { PdfFailure } from "@/lib/pdf/pdf-failure"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { formatSize } from "@/components/chat/file-view-notices"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { galleryOf } from "@/lib/gateway-gallery"
import { gatewayFileLanguage, withinHighlightLimit } from "@/lib/gateway-file-kind"
import { htmlPreviewDocument } from "@/lib/html-preview-document"
import { probeGatewayFile, type GatewayFileProbe } from "@/lib/gateway-file-probe"
import { canSaveFiles, saveGatewayFileReport, shellSavesFiles, type SaveOutcome } from "@/lib/save-gateway-file"
import { useGatewayMediaSrc } from "@/lib/use-gateway-media-src"
import { useTheme } from "@/routes/providers"
import { InlineMessage } from "@/components/ui/inline-message"

/**
 * Everything the viewer shows is the gateway's bytes as plain data: a picture only ever in an `<img>` (an SVG
 * included), media in the media players, text as escaped text or markdown through the app's own renderer. Nothing
 * fetched is put in an `<object>`, `<embed>`, `dangerouslySetInnerHTML` or a blob document: a blob URL inherits the
 * app's origin (in the native shell, the bridge), so an HTML or SVG file framed that way would be script in the app.
 * The one framed thing is an HTML file's preview (`HtmlPreview`), and only as a `sandbox=""` `srcdoc` frame: an opaque
 * origin with no script, no parent access and no storage, of a document cleaned of everything that fetches without a
 * click and put under a policy of its own (see `htmlPreviewDocument`).
 * A PDF is drawn page by page onto canvases by pdf.js (components/pdf): bytes read by range through the app's transport,
 * and no document, frame or blob URL ever holds them. A file that is none of those kinds is a card with Save/Share.
 */

/** The probe of `file`, loading until it lands (and again when `file` changes). */
function useGatewayFileProbe(file: GatewayFileRef): GatewayFileProbe {
  const [probe, setProbe] = useState<{ url: string; value: GatewayFileProbe } | null>(null)
  const { url, name } = file
  useEffect(() => {
    const controller = new AbortController()
    void probeGatewayFile({ url, name }, controller.signal).then((value) => {
      if (!controller.signal.aborted) setProbe({ url, value })
    })
    return () => controller.abort()
  }, [url, name])
  return probe?.url === file.url ? probe.value : { status: "loading" }
}

const SAVE_MESSAGES: Partial<Record<SaveOutcome, string>> = {
  shared: "Shared",
  saved: "Saved",
  retry: "Tap Save again to share",
  unavailable: "Saving isn't available here",
  failed: "Couldn't save this file",
}

const ICON_BUTTON = "focus-outline pointer-events-auto grid size-10 flex-none place-items-center rounded-full text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] active:scale-[0.96]"

const LABELLED_BUTTON = "focus-outline pointer-events-auto inline-flex h-10 items-center gap-2 rounded-full bg-[var(--fill-secondary)] px-4 text-[length:var(--text-body)] font-medium text-[var(--text-primary)] outline-none transition-colors hover:bg-[var(--fill-tertiary)] active:scale-[0.98] disabled:opacity-60"

/** Save/Share for the open file: the desktop shell's Downloads folder, a phone's share sheet where it has one, else a blob download. Never navigates. */
function SaveButton({ file, bytes, label, labelled = false }: { file: GatewayFileRef; bytes?: Blob; label?: string; labelled?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const available = useMemo(() => canSaveFiles(), [])
  if (!available) return null
  const toDownloads = shellSavesFiles()
  const save = async () => {
    setBusy(true)
    setMessage(null)
    const { outcome, message: said } = await saveGatewayFileReport(file, bytes)
    setBusy(false)
    setMessage(said ?? SAVE_MESSAGES[outcome] ?? null)
  }
  return (
    <>
      {message && <InlineMessage level="info" as="span" data-testid="gateway-file-save-status" className="truncate">{message}</InlineMessage>}
      <button
        type="button"
        data-testid="gateway-file-save"
        aria-label={toDownloads ? `Save ${file.name} to Downloads` : (label ?? `Save ${file.name}`)}
        title={toDownloads ? "Save to Downloads" : "Save or share"}
        disabled={busy}
        onClick={() => void save()}
        className={labelled ? LABELLED_BUTTON : ICON_BUTTON}
      >
        <Download size={16} aria-hidden />
        {labelled && "Save"}
      </button>
    </>
  )
}

function Notice({ children, testId = "gateway-file-error" }: { children: ReactNode; testId?: string }) {
  return (
    <p role="alert" data-testid={testId} className="m-auto px-6 text-center text-[length:var(--text-body)] text-[var(--text-secondary)]">
      {children}
    </p>
  )
}

/**
 * A picture, fitted to the viewer, on the tab's own surface. The zoom and pan are the shared image viewer's
 * (ui/image-viewer.tsx): wheel and trackpad zoom around the pointer, pinch, drag, a click or tap to zoom in and out,
 * and + / - / 0 and the arrows while the picture has focus. In a tab keys are heard only there, never on the window:
 * the viewer is often a tab beside a chat, and a "-" typed into its composer is not a zoom. The full page owns the
 * keyboard, as a modal does.
 */
function ImageBody({ file, embedded, onZoom, onSwipe }: { file: GatewayFileRef; embedded: boolean; onZoom: (zoom: number) => void; onSwipe?: (swipe: Swipe) => void }) {
  const media = useGatewayMediaSrc(file.url)
  const [broken, setBroken] = useState(false)
  const [handle, setHandle] = useState<ImageViewerHandle | null>(null)
  const [zoom, setZoom] = useState(1)
  const [actualScale, setActualScale] = useState<number | undefined>(undefined)
  useEffect(() => preloadImageViewer(), [])
  if (broken || media.failed) return <Notice>{embedded ? "This image" : file.name} could not be loaded.</Notice>
  if (!media.src) return <p className="m-auto text-[length:var(--text-body)] text-[var(--text-tertiary)]">Loading image…</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-x-3 bottom-0 top-3">
          <ImageViewer
            src={media.src}
            alt={file.name}
            keys={embedded ? "element" : "window"}
            label={`${file.name}, zoom with + and -`}
            stageTestId="gateway-file-image-stage"
            imageTestId="gateway-file-image"
            handleRef={setHandle}
            onScaleChange={(next) => { setZoom(next); onZoom(next) }}
            onActualScaleChange={setActualScale}
            onSwipe={onSwipe}
            onError={() => setBroken(true)}
          />
        </div>
      </div>
      <ImageZoomControls handle={handle} zoom={zoom} actualScale={actualScale} testIdPrefix="gateway-file" className="mx-auto my-1 pb-[env(safe-area-inset-bottom)]" />
    </div>
  )
}

function VideoBody({ file, embedded }: { file: GatewayFileRef; embedded: boolean }) {
  // The player takes the gateway address itself and routes its poster and bytes through the transport: nothing is
  // fetched whole here first, and the poster and the data-saver variant stay available.
  return (
    <div data-testid="gateway-file-video" className="m-auto w-full max-w-[960px] p-3">
      <VideoPlayer src={file.url} name={file.name} saveRef={file} nameless={embedded} className="max-w-none" />
    </div>
  )
}

function AudioBody({ file, embedded }: { file: GatewayFileRef; embedded: boolean }) {
  const media = useGatewayMediaSrc(file.url)
  if (media.failed) return <Notice>{embedded ? "This file" : file.name} could not be loaded.</Notice>
  if (!media.src) return <p className="m-auto text-[length:var(--text-body)] text-[var(--text-tertiary)]">Loading audio…</p>
  return (
    <div className="m-auto w-full max-w-[560px] p-4">
      <audio data-testid="gateway-file-audio" controls src={media.src} aria-label={file.name} className="w-full" />
    </div>
  )
}

/** A text too large to highlight: one text node in one `<pre>` (React escapes it), so the page stays a handful of elements. */
function PlainText({ text }: { text: string }) {
  return (
    <>
      <p data-testid="gateway-file-plain-note" className="mb-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        Large file: shown without highlighting
      </p>
      <pre
        data-testid="gateway-file-plain"
        className="m-0 overflow-auto rounded-[var(--radius-md,12px)] border border-[var(--separator)] bg-[var(--bg-secondary)] p-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--text-primary)]"
        style={{ fontFamily: "var(--font-mono)", maxWidth: "100%", whiteSpace: "pre" }}
      >
        {text}
      </pre>
    </>
  )
}

function TextBody({ file, text, markdown }: { file: GatewayFileRef; text: string; markdown: boolean }) {
  const { theme } = useTheme()
  const isDark = useMemo(() => {
    if (typeof document !== "undefined") {
      const attr = document.documentElement.getAttribute("data-theme")
      if (attr) return attr !== "light"
    }
    return theme !== "light"
  }, [theme])
  const small = useMemo(() => withinHighlightLimit(text), [text])
  return (
    <div data-testid="gateway-file-text" className="mx-auto w-full min-w-0 max-w-[960px] px-[var(--space-4)] pb-[var(--space-6)] pt-[var(--space-2)]">
      {!small ? (
        <PlainText text={text} />
      ) : markdown ? (
        <MarkdownView content={text} isDark={isDark} underPageTitle />
      ) : (
        <SyntaxHighlighter
          language={gatewayFileLanguage(file.name)}
          style={isDark ? oneDark : oneLight}
          customStyle={{
            margin: 0,
            maxWidth: "100%",
            borderRadius: "var(--radius-md, 12px)",
            fontSize: "var(--text-footnote)",
            fontFamily: "var(--font-mono)",
            border: "1px solid var(--separator)",
          }}
          // Long lines scroll sideways: with line numbers the highlighter makes each wrapped line a flex row, and a
          // narrow screen then breaks every token apart.
          codeTagProps={{ style: { whiteSpace: "pre" } }}
          showLineNumbers
        >
          {text}
        </SyntaxHighlighter>
      )}
    </div>
  )
}

/**
 * An HTML file drawn as the page it is. The frame's `sandbox` has no tokens at all: no `allow-scripts`, so nothing in
 * the file runs; no `allow-same-origin`, so the page's origin is opaque and it can reach neither this document, its
 * storage, the gateway token nor the native bridge; and none of the popup, form, top-navigation or download tokens.
 * The document is the file's own text, cleaned, as `srcdoc` (see `htmlPreviewDocument`): there is no address to put a
 * token in. The page gets a white canvas of its own, as a browser gives it, whatever the app's theme.
 */
function HtmlPreview({ file, text }: { file: GatewayFileRef; text: string }) {
  const srcDoc = useMemo(() => htmlPreviewDocument(text), [text])
  return (
    <iframe
      data-testid="gateway-file-html-preview"
      title={`Preview of ${file.name}`}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      className="min-h-0 w-full flex-1 border-0 bg-white"
    />
  )
}

type HtmlMode = "preview" | "source"

const HTML_MODES: readonly (readonly [HtmlMode, string])[] = [["preview", "Preview"], ["source", "Source"]]

/** The Preview / Source switch for an HTML file. It sits in the header, on the row of the Open and Save buttons. */
function HtmlModeToggle({ mode, onChange }: { mode: HtmlMode; onChange: (mode: HtmlMode) => void }) {
  return (
    <div role="group" aria-label="HTML view" className="flex flex-none items-center gap-1">
      {HTML_MODES.map(([value, label]) => (
        <button
          key={value}
          type="button"
          data-testid={`gateway-file-html-mode-${value}`}
          aria-pressed={mode === value}
          onClick={() => onChange(value)}
          className={`focus-outline inline-flex h-10 items-center rounded-full px-3 text-[length:var(--text-footnote)] font-medium outline-none transition-colors ${mode === value ? "bg-[var(--fill-secondary)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:bg-[var(--fill-tertiary)]"}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function HtmlBody({ file, text, mode }: { file: GatewayFileRef; text: string; mode: HtmlMode }) {
  return (
    <div data-testid="gateway-file-html" className="flex min-h-0 flex-1 flex-col">
      {mode === "preview" ? <HtmlPreview file={file} text={text} /> : <TextBody file={file} text={text} markdown={false} />}
    </div>
  )
}

/** What a card says under the file's type and size: why the viewer shows no more of it when it knows, else what a card is. */
function cardNote(reason: string | undefined, saveable: boolean): string {
  if (reason) return reason
  return saveable ? "This kind of file can't be previewed here." : "This kind of file can't be previewed or saved from here."
}

/** A card's buttons: Retry where another try could help, and Save/Share where the platform has one. */
function CardActions({ file, bytes, saveable, onRetry }: { file: GatewayFileRef; bytes?: Blob; saveable: boolean; onRetry?: () => void }) {
  if (!saveable && !onRetry) return null
  return (
    <div className="flex items-center gap-2">
      {onRetry && <button type="button" data-testid="gateway-file-retry" onClick={onRetry} className={LABELLED_BUTTON}>Retry</button>}
      {saveable && <SaveButton file={file} bytes={bytes} label={`Save ${file.name}`} labelled />}
    </div>
  )
}

/** A file shown as a card: its type and size, and Save/Share. `reason` says why a file the viewer could have shown is a card; `onRetry` offers another try where one could help. */
function FileCard({ file, mime, size, bytes, embedded, reason, onRetry }: { file: GatewayFileRef; mime: string; size: number | null; bytes?: Blob; embedded: boolean; reason?: string; onRetry?: () => void }) {
  const type = mime.split(";")[0].trim() || "Unknown type"
  const [saveable] = useState(() => canSaveFiles())
  return (
    <div data-testid="gateway-file-card" className="m-auto flex w-full max-w-[360px] flex-col items-center gap-4 p-6 text-center">
      <span className="grid size-16 place-items-center rounded-[var(--radius-lg)] bg-[var(--fill-tertiary)] text-[var(--text-secondary)] [&_svg]:size-8">
        <FileTypeIcon mime={mime} name={file.name} />
      </span>
      <div className="min-w-0 max-w-full">
        {/* In a tab the file's name is the tab's own title, so the card does not say it again. */}
        {!embedded && <p className="break-words text-[length:var(--text-body)] font-medium text-[var(--text-primary)]">{file.name}</p>}
        <p className={`${embedded ? "" : "mt-1 "}text-[length:var(--text-footnote)] text-[var(--text-tertiary)]`}>
          {[type, size !== null ? formatSize(size) : null].filter(Boolean).join(" · ")}
        </p>
      </div>
      <p data-testid={reason ? "gateway-file-card-reason" : undefined} role={reason ? "alert" : undefined} className="text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        {cardNote(reason, saveable)}
      </p>
      <CardActions file={file} bytes={bytes} saveable={saveable} onRetry={onRetry} />
    </div>
  )
}

function Loading() {
  return <p className="m-auto text-[length:var(--text-body)] text-[var(--text-tertiary)]">Loading…</p>
}

/** A text kind of file the probe has read, drawn as a page, markdown or highlighted text; null for any other. */
function readableText(file: GatewayFileRef, probe: Extract<GatewayFileProbe, { status: "ready" }>, htmlMode: HtmlMode): ReactNode {
  if (probe.text === undefined) return null
  if (probe.kind === "html") return <HtmlBody file={file} text={probe.text} mode={htmlMode} />
  if (probe.kind === "text" || probe.kind === "markdown") return <TextBody file={file} text={probe.text} markdown={probe.kind === "markdown"} />
  return null
}

/** What the probe settled the file to be, drawn the one way each kind is drawn. */
function Body({ file, probe, embedded, htmlMode, onZoom, onSwipe }: { file: GatewayFileRef; probe: GatewayFileProbe; embedded: boolean; htmlMode: HtmlMode; onZoom: (zoom: number) => void; onSwipe?: (swipe: Swipe) => void }) {
  if (probe.status === "loading") return <Loading />
  if (probe.status === "error") return <Notice>{probe.message}</Notice>
  if (probe.kind === "image") return <ImageBody file={file} embedded={embedded} onZoom={onZoom} onSwipe={onSwipe} />
  if (probe.kind === "video") return <VideoBody file={file} embedded={embedded} />
  if (probe.kind === "audio") return <AudioBody file={file} embedded={embedded} />
  if (probe.kind === "pdf") return <PdfBody file={file} size={probe.size} ranges={probe.ranges ?? null} renderFailure={(failure: PdfFailure, retry) => <FileCard file={file} mime={probe.mime} size={probe.size} embedded={embedded} reason={failure.reason} onRetry={retry} />} />
  const text = readableText(file, probe, htmlMode)
  if (text) return text
  return <FileCard file={file} mime={probe.mime} size={probe.size} bytes={probe.bytes} embedded={embedded} />
}

function Header({ file, embedded, onBack, view, position, actions, save }: { file: GatewayFileRef; embedded: boolean; onBack?: () => void; view?: ReactNode; position?: ReactNode; actions?: ReactNode; save: ReactNode }) {
  return (
    <header
      className="flex flex-none items-center gap-1 border-b border-[var(--separator)] px-2"
      style={embedded ? undefined : { paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="flex h-12 min-w-0 flex-1 items-center gap-1">
        {onBack && (
          <button type="button" data-testid="gateway-file-back" aria-label="Back" title="Back" onClick={onBack} className={ICON_BUTTON}>
            <ArrowLeft size={18} aria-hidden />
          </button>
        )}
        <h1 data-testid="gateway-file-name" className={`min-w-0 flex-1 truncate px-1 text-[length:var(--text-headline)] font-semibold text-[var(--text-primary)] ${embedded ? "sr-only" : ""}`}>
          {file.name}
        </h1>
        {view}
      </div>
      {position}
      {actions}
      {save}
    </header>
  )
}

const STEP_BUTTON = "focus-outline pointer-events-auto absolute top-1/2 z-10 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-[var(--material-thick-opaque)] text-[var(--text-secondary)] shadow-[var(--shadow-overlay)] outline-none transition-transform duration-150 ease-out hover:text-[var(--text-primary)] active:scale-[0.96]"

/**
 * The pictures that were opened together with `file` (a comment's screenshots, a Todo's attachment list), and which
 * of them is showing. Stepping stays in this view, wraps at either end, and starts the next picture at fit. The group
 * is whatever the opener filed (lib/gateway-gallery.ts); a file opened alone, or by an address with nothing filed,
 * is a group of one and has no way to step.
 */
function useGallery(file: GatewayFileRef) {
  const group = useMemo(() => galleryOf(file), [file])
  const [picked, setPicked] = useState<{ from: string; url: string }>({ from: file.url, url: file.url })
  const shown = (picked.from === file.url ? group.find((member) => member.url === picked.url) : undefined) ?? group.find((member) => member.url === file.url) ?? file
  const index = Math.max(0, group.findIndex((member) => member.url === shown.url))
  const step = useCallback((direction: -1 | 1) => {
    if (group.length < 2) return
    setPicked({ from: file.url, url: group[(index + direction + group.length) % group.length].url })
  }, [group, index, file.url])
  return { shown, count: group.length, index, step }
}

const ARROW_DIRECTION: Partial<Record<string, -1 | 1>> = { ArrowLeft: -1, ArrowRight: 1 }

/** A key with no modifier, typed anywhere but into a field. */
function isPlain(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false
  const target = event.target
  return !(target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)))
}

/**
 * The keys of the viewer: the arrows step through a group, and on the full page Escape goes back. A zoomed picture
 * keeps the arrows (they move it) and the Escape (it goes back to fit). The full page owns the keyboard; a tab beside
 * a chat hears keys only while focus is inside it, and hears them first (see `onKeyDownCapture` below).
 */
function useViewerKeys({ embedded, stepping, step, onBack, resetKey }: { embedded: boolean; stepping: boolean; step: (direction: -1 | 1) => void; onBack?: () => void; resetKey: string }) {
  const zoomed = useRef(false)
  useEffect(() => { zoomed.current = false }, [resetKey])
  const onZoom = useCallback((zoom: number) => { zoomed.current = zoom > 1.01 }, [])
  const onKey = useCallback((event: KeyboardEvent | ReactKeyboardEvent) => {
    if (!isPlain(event) || event.defaultPrevented || zoomed.current) return
    const direction = ARROW_DIRECTION[event.key]
    if (direction && stepping) {
      event.preventDefault()
      step(direction)
    } else if (event.key === "Escape" && !embedded && onBack) {
      event.preventDefault()
      onBack()
    }
  }, [stepping, step, embedded, onBack])
  useEffect(() => {
    if (embedded) return
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [embedded, onKey])
  return { onZoom, onKey }
}

function GalleryPosition({ index, count }: { index: number; count: number }) {
  return (
    <span data-testid="gateway-file-position" aria-label={`Image ${index + 1} of ${count}`} className="flex-none px-2 text-[length:var(--text-footnote)] tabular-nums text-[var(--text-secondary)]">
      {index + 1} / {count}
    </span>
  )
}

function GalleryButtons({ step }: { step: (direction: -1 | 1) => void }) {
  return (
    <>
      <button type="button" data-testid="gateway-file-prev" aria-label="Previous image" title="Previous image" onClick={() => step(-1)} className={`${STEP_BUTTON} left-2`}>
        <ChevronLeft size={19} aria-hidden />
      </button>
      <button type="button" data-testid="gateway-file-next" aria-label="Next image" title="Next image" onClick={() => step(1)} className={`${STEP_BUTTON} right-2`}>
        <ChevronRight size={19} aria-hidden />
      </button>
    </>
  )
}

/** The full page names the browser tab for the file; a tab beside a chat is named by its own strip. */
function useFullPageTitle(embedded: boolean, name: string) {
  useEffect(() => {
    if (embedded) return
    const previous = document.title
    document.title = name
    return () => { document.title = previous }
  }, [embedded, name])
}

/** Save/Share for the file, once the gateway has answered and the file is something the viewer shows. */
function HeaderSave({ file, probe }: { file: GatewayFileRef; probe: GatewayFileProbe }) {
  if (probe.status !== "ready" || probe.kind === "file") return null
  return <SaveButton file={file} bytes={probe.bytes} />
}

/** The body's scrolling area, with the group's buttons over it when there is a group to step through. */
function Stage({ stepping, step, children }: { stepping: boolean; step: (direction: -1 | 1) => void; children: ReactNode }) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-auto" data-scrollable>{children}</div>
      {stepping && <GalleryButtons step={step} />}
    </div>
  )
}

/**
 * A group's arrow keys need focus inside the view: a fresh open takes it (the reader just asked for this picture), and
 * a step keeps it. Stepping replaces the stage, and a focused node that goes takes focus to the page, so focus that
 * was on the stage or nowhere comes back to the view; focus on a button the reader used stays on it.
 */
function useGalleryFocus(root: RefObject<HTMLDivElement | null>, stepping: boolean, url: string) {
  useEffect(() => {
    if (stepping) root.current?.focus({ preventScroll: true })
  }, [root, stepping])
  useEffect(() => {
    const active = document.activeElement
    if (stepping && (!active || active === document.body)) root.current?.focus({ preventScroll: true })
  }, [root, stepping, url])
}

/** The HTML Preview / Source choice, which the header shows; it starts at Preview for each file opened. */
function useHtmlMode(url: string, probe: GatewayFileProbe): { htmlMode: HtmlMode; htmlToggle: ReactNode } {
  const [choice, setChoice] = useState<{ url: string; mode: HtmlMode }>({ url, mode: "preview" })
  const htmlMode = choice.url === url ? choice.mode : "preview"
  const isHtml = probe.status === "ready" && probe.kind === "html" && probe.text !== undefined
  return { htmlMode, htmlToggle: isHtml ? <HtmlModeToggle mode={htmlMode} onChange={(mode) => setChoice({ url, mode })} /> : undefined }
}

/** A file shown inside the app: in a tab beside a chat (`embedded`), or full screen as the `/view` route's page. */
export function GatewayFileView({ file: opened, embedded = false, onBack, actions }: {
  file: GatewayFileRef
  embedded?: boolean
  onBack?: () => void
  actions?: ReactNode
}) {
  const { shown: file, count, index, step } = useGallery(opened)
  const probe = useGatewayFileProbe(file)
  // What the gateway calls the file, once it has answered, rather than the text of the link that opened it.
  const shown = probe.status === "ready" && probe.name ? { url: file.url, name: probe.name } : file
  useFullPageTitle(embedded, shown.name)

  const { htmlMode, htmlToggle } = useHtmlMode(file.url, probe)

  const stepping = count > 1
  const root = useRef<HTMLDivElement>(null)
  useGalleryFocus(root, stepping, file.url)
  const { onZoom, onKey } = useViewerKeys({ embedded, stepping, step, onBack, resetKey: file.url })
  const onSwipe = useCallback((swipe: Swipe) => { if (swipe !== "down") step(swipe === "left" ? 1 : -1) }, [step])

  return (
    <div
      ref={root}
      tabIndex={-1}
      data-testid="gateway-file-view"
      data-embedded={embedded ? "true" : "false"}
      // Captured: the zoom library takes every arrow for itself on its way up from the picture, so the group must hear it first.
      onKeyDownCapture={embedded ? onKey : undefined}
      className={`flex min-h-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text-primary)] outline-none ${embedded ? "h-full flex-1" : "h-[100dvh] w-full"}`}
    >
      <Header
        file={shown}
        embedded={embedded}
        onBack={onBack}
        actions={actions}
        view={htmlToggle}
        position={stepping ? <GalleryPosition index={index} count={count} /> : undefined}
        save={<HeaderSave file={shown} probe={probe} />}
      />
      <Stage stepping={stepping} step={step}>
        <Body key={file.url} file={shown} probe={probe} embedded={embedded} htmlMode={htmlMode} onZoom={onZoom} onSwipe={stepping ? onSwipe : undefined} />
      </Stage>
    </div>
  )
}
