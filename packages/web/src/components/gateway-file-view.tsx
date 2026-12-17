import { useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowLeft, Download } from "@/components/ui/icon"
import { ImageViewer, ImageZoomControls, preloadImageViewer, type ImageViewerHandle } from "@/components/ui/image-viewer"
import { MarkdownView, SyntaxHighlighter, oneDark, oneLight } from "@/components/markdown-view"
import { VideoPlayer } from "@/components/ui/video-player"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { formatSize } from "@/components/chat/file-view-notices"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { gatewayFileLanguage, withinHighlightLimit } from "@/lib/gateway-file-kind"
import { probeGatewayFile, type GatewayFileProbe } from "@/lib/gateway-file-probe"
import { canSaveFiles, saveGatewayFile, type SaveOutcome } from "@/lib/save-gateway-file"
import { useGatewayMediaSrc } from "@/lib/use-gateway-media-src"
import { useTheme } from "@/routes/providers"

/**
 * Everything the viewer shows is the gateway's bytes as plain data: a picture only ever in an `<img>` (an SVG
 * included), media in the media players, text as escaped text or markdown through the app's own renderer. Nothing
 * fetched is put in an `<iframe>`, `<object>`, `<embed>`, `dangerouslySetInnerHTML` or a blob document: a blob
 * URL inherits the app's origin (in the native shell, the bridge), so an HTML or SVG file framed that way would be
 * script in the app. A file that is none of those kinds is a card with Save/Share.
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

/** Save/Share for the open file: the platform's share sheet where it has one, else a blob download. Never navigates. */
function SaveButton({ file, bytes, label, labelled = false }: { file: GatewayFileRef; bytes?: Blob; label?: string; labelled?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const available = useMemo(() => canSaveFiles(), [])
  if (!available) return null
  const save = async () => {
    setBusy(true)
    setMessage(null)
    const outcome = await saveGatewayFile(file, bytes)
    setBusy(false)
    setMessage(SAVE_MESSAGES[outcome] ?? null)
  }
  return (
    <>
      {message && <span role="status" data-testid="gateway-file-save-status" className="truncate text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">{message}</span>}
      <button
        type="button"
        data-testid="gateway-file-save"
        aria-label={label ?? `Save ${file.name}`}
        title="Save or share"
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
 * (ui/image-viewer.tsx): wheel and trackpad zoom around the pointer, pinch, drag, double-click, and + / - / 0 and the
 * arrows while the picture has focus. Keys are heard only there, never on the window: the viewer is often a tab beside
 * a chat, and a "-" typed into its composer is not a zoom.
 */
function ImageBody({ file, embedded }: { file: GatewayFileRef; embedded: boolean }) {
  const media = useGatewayMediaSrc(file.url)
  const [broken, setBroken] = useState(false)
  const [handle, setHandle] = useState<ImageViewerHandle | null>(null)
  const [zoom, setZoom] = useState(1)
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
            keys="element"
            label={`${file.name}, zoom with + and -`}
            stageTestId="gateway-file-image-stage"
            imageTestId="gateway-file-image"
            handleRef={setHandle}
            onScaleChange={setZoom}
            onError={() => setBroken(true)}
          />
        </div>
      </div>
      <ImageZoomControls handle={handle} zoom={zoom} testIdPrefix="gateway-file" className="mx-auto my-1 pb-[env(safe-area-inset-bottom)]" />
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
        <MarkdownView content={text} isDark={isDark} />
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

function FileCard({ file, mime, size, bytes, embedded }: { file: GatewayFileRef; mime: string; size: number | null; bytes?: Blob; embedded: boolean }) {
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
      <p className="text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        {saveable ? "This kind of file can't be previewed here." : "This kind of file can't be previewed or saved from here."}
      </p>
      {saveable && (
        <div className="flex items-center gap-2">
          <SaveButton file={file} bytes={bytes} label={`Save ${file.name}`} labelled />
        </div>
      )}
    </div>
  )
}

function Loading() {
  return <p className="m-auto text-[length:var(--text-body)] text-[var(--text-tertiary)]">Loading…</p>
}

/** What the probe settled the file to be, drawn the one way each kind is drawn. */
function Body({ file, probe, embedded }: { file: GatewayFileRef; probe: GatewayFileProbe; embedded: boolean }) {
  if (probe.status === "loading") return <Loading />
  if (probe.status === "error") return <Notice>{probe.message}</Notice>
  if (probe.kind === "image") return <ImageBody file={file} embedded={embedded} />
  if (probe.kind === "video") return <VideoBody file={file} embedded={embedded} />
  if (probe.kind === "audio") return <AudioBody file={file} embedded={embedded} />
  if ((probe.kind === "text" || probe.kind === "markdown") && probe.text !== undefined) {
    return <TextBody file={file} text={probe.text} markdown={probe.kind === "markdown"} />
  }
  return <FileCard file={file} mime={probe.mime} size={probe.size} bytes={probe.bytes} embedded={embedded} />
}

function Header({ file, embedded, onBack, actions, save }: { file: GatewayFileRef; embedded: boolean; onBack?: () => void; actions?: ReactNode; save: ReactNode }) {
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
      </div>
      {actions}
      {save}
    </header>
  )
}

/**
 * A gateway file shown inside the app: in a tab beside a chat (`embedded`), or full screen as the `/view` route's page.
 * `onBack` puts a back button first in the header; `actions` are more header controls, before Save/Share.
 */
export function GatewayFileView({ file, embedded = false, onBack, actions }: {
  file: GatewayFileRef
  embedded?: boolean
  onBack?: () => void
  actions?: ReactNode
}) {
  const probe = useGatewayFileProbe(file)
  // What the gateway calls the file, once it has answered, rather than the text of the link that opened it.
  const shown = probe.status === "ready" && probe.name ? { url: file.url, name: probe.name } : file
  useEffect(() => {
    if (embedded) return
    const previous = document.title
    document.title = shown.name
    return () => { document.title = previous }
  }, [embedded, shown.name])

  const bytes = probe.status === "ready" ? probe.bytes : undefined
  const showSave = probe.status === "ready" && probe.kind !== "file"
  return (
    <div
      data-testid="gateway-file-view"
      data-embedded={embedded ? "true" : "false"}
      className={`flex min-h-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text-primary)] ${embedded ? "h-full flex-1" : "h-[100dvh] w-full"}`}
    >
      <Header file={shown} embedded={embedded} onBack={onBack} actions={actions} save={showSave ? <SaveButton file={shown} bytes={bytes} /> : null} />
      <div className="flex min-h-0 flex-1 flex-col overflow-auto"><Body file={shown} probe={probe} embedded={embedded} /></div>
    </div>
  )
}
