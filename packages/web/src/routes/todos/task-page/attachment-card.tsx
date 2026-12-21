import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react"
import { Download } from "@/components/ui/icon"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { gatewayFileRef } from "@/lib/gateway-file"
import { gatewayFileKind } from "@/lib/gateway-file-kind"
import { usePdfThumbnail } from "@/lib/pdf/use-pdf-thumbnail"
import { canSaveFiles, saveGatewayFile } from "@/lib/save-gateway-file"
import { AttachmentTile, type AttachmentPreview } from "./attachment-preview"

/* One file of the Files tab: a full-width rounded card that is the preview of the file itself. A picture or video
 * fills the card; a PDF shows its first page once drawn (its type until then, and for good if it cannot be); any other
 * file shows its type. The title sits over the top edge, the size and where the file came from over the
 * bottom, and Save and Remove are buttons laid over the corner, always drawn (a hover-only control does not exist
 * on a phone). A plain tap anywhere else on the card opens the file in the app's viewer.
 *
 * Over a picture the text is white on a scrim, which reads on any image; over the plain type surface it takes the
 * theme's own ink, so it reads there in both themes. */

const ROUND_BUTTON = "focus-outline pointer-events-auto grid size-11 flex-none place-items-center rounded-full outline-none transition-colors active:scale-[0.96] min-[701px]:size-9"
const ON_PICTURE = "bg-[var(--scrim)] text-white hover:bg-[var(--scrim)]/80"
const ON_SURFACE = "bg-[var(--fill-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"

/** Saves (or shares) the file where the platform can; never navigates. */
function SaveControl({ attachment, onPicture }: { attachment: WorkItemAttachmentWire; onPicture: boolean }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const available = useMemo(() => canSaveFiles(), [])
  if (!available) return null
  const save = async () => {
    const file = gatewayFileRef(api.workItemAttachmentUrl(attachment.workItemId, attachment.id), attachment.filename, attachment.mime)
    if (!file) return
    setBusy(true)
    setFailed(false)
    const outcome = await saveGatewayFile(file)
    setBusy(false)
    setFailed(outcome === "failed" || outcome === "unavailable")
  }
  return (
    <button
      type="button"
      data-testid={`attachment-save-${attachment.id}`}
      aria-label={failed ? `Couldn't save ${attachment.filename}; try again` : `Download ${attachment.filename}`}
      title={failed ? "Couldn't save this file" : "Download"}
      disabled={busy}
      onClick={() => void save()}
      className={`${ROUND_BUTTON} ${onPicture ? ON_PICTURE : ON_SURFACE} disabled:opacity-60`}
    >
      <Download size={16} aria-hidden />
    </button>
  )
}

interface CardProps {
  attachment: WorkItemAttachmentWire
  preview: AttachmentPreview
  gallery: WorkItemAttachmentWire[]
  /** The file has a picture to show (an image or video whose bytes still load); otherwise its type fills the card. */
  previewable: boolean
  /** A plain tap on a file without a picture: its link, opening the viewer. */
  open: (event: MouseEvent<HTMLAnchorElement>) => void
  /** The corner button, drawn for a picture or for the plain type surface behind it. */
  remove: (onPicture: boolean) => ReactNode
  /** "From a comment", or nothing for a file on the Todo itself. */
  source: (onPicture: boolean) => ReactNode
}

/** The file's type as a link that opens it in the viewer: the face of any file with no picture, and of a PDF until its first page is drawn (or for good if it cannot be). */
function TypeFace({ attachment, open }: Pick<CardProps, "attachment" | "open">) {
  return (
    <a
      href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      data-testid={`attachment-chip-${attachment.id}`}
      aria-label={`Open ${attachment.filename}`}
      className="focus-outline grid h-full w-full place-items-center text-[var(--text-quaternary)] outline-none transition-colors hover:bg-[var(--fill-secondary)]"
    >
      <FileTypeIcon mime={attachment.mime} name={attachment.filename} size={56} aria-hidden />
    </a>
  )
}

/** A PDF is previewed by page 1, drawn here when the card is near the screen. Drawn, it is the picture of the card; until then, or if it cannot be drawn, the card keeps its type face. */
function PdfCardFace({ attachment, open, page }: Pick<CardProps, "attachment" | "open"> & { page: PdfPage }) {
  if (page.status !== "ready") return <TypeFace attachment={attachment} open={open} />
  return (
    <a
      href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      data-testid={`attachment-chip-${attachment.id}`}
      aria-label={`Open ${attachment.filename}`}
      className="focus-outline block h-full w-full bg-white outline-none"
    >
      <img
        src={page.src}
        alt=""
        data-testid={`attachment-pdf-thumb-${attachment.id}`}
        decoding="async"
        draggable={false}
        className="block h-full w-full object-cover object-top"
      />
    </a>
  )
}

type PdfPage = ReturnType<typeof usePdfThumbnail>

/** The card's width on a desktop column, drawn at when the card cannot be measured. */
const PDF_FALLBACK_WIDTH = 640

/** The card's face: the picture (a tile that opens the viewer), a PDF's first page, or the file's type as a link that opens the viewer. */
function CardFace({ attachment, preview, gallery, previewable, open, page }: Omit<CardProps, "remove" | "source"> & { page: PdfPage | null }) {
  if (page) return <PdfCardFace attachment={attachment} open={open} page={page} />
  if (previewable) return <AttachmentTile attachment={attachment} preview={preview} gallery={gallery} fill />
  return <TypeFace attachment={attachment} open={open} />
}

export function AttachmentCard(props: CardProps) {
  const { attachment, previewable, remove, source } = props
  const card = useRef<HTMLLIElement>(null)
  const pdf = gatewayFileKind(attachment.mime, attachment.filename) === "pdf"
  // The card is watched and measured, so the page is drawn at the card's own width and only once it is near the screen.
  const page = usePdfThumbnail({ enabled: pdf, url: api.workItemAttachmentUrl(attachment.workItemId, attachment.id), size: attachment.bytes, target: card, fallbackWidth: PDF_FALLBACK_WIDTH })
  const onPicture = previewable || (pdf && page.status === "ready")
  return (
    <li
      ref={card}
      data-testid={`attachment-row-${attachment.id}`}
      data-pdf-thumbnail={pdf ? page.status : undefined}
      className="relative aspect-[1.618/1] w-full min-w-0 overflow-hidden rounded-[16px] bg-[var(--fill-tertiary)] shadow-[var(--shadow-ambient)] min-[701px]:max-h-[380px]"
    >
      <CardFace {...props} page={pdf ? page : null} />
      <div className={`pointer-events-none absolute inset-x-0 top-0 flex items-start gap-2 p-2 pl-3.5 ${onPicture ? "bg-gradient-to-b from-[var(--scrim)] to-transparent" : ""}`}>
        <span
          data-testid={`attachment-title-${attachment.id}`}
          className={`min-w-0 flex-1 pt-1.5 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere] ${onPicture ? "text-white" : "text-[var(--text-primary)]"}`}
        >
          {attachment.filename}
        </span>
        <SaveControl attachment={attachment} onPicture={onPicture} />
        {remove(onPicture)}
      </div>
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-3 px-3.5 pb-2.5 pt-8 text-[11.5px] ${onPicture ? "bg-gradient-to-t from-[var(--scrim)] to-transparent text-white" : "text-[var(--text-tertiary)]"}`}>
        <span data-testid={`attachment-size-${attachment.id}`}>{formatBytes(attachment.bytes)}</span>
        <span className="pointer-events-auto">{source(onPicture)}</span>
      </div>
    </li>
  )
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
