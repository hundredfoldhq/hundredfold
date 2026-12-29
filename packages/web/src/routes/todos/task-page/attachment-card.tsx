import { useRef, type MouseEvent, type ReactNode } from "react"
import { SaveLink } from "@/components/save-link"
import { Download } from "@/components/ui/icon"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { gatewayFileRef } from "@/lib/gateway-file"
import { gatewayFileKind } from "@/lib/gateway-file-kind"
import { usePdfThumbnail } from "@/lib/pdf/use-pdf-thumbnail"
import { AttachmentTile, type AttachmentPreview } from "./attachment-preview"

/* One file of the Files tab: a full-width rounded card that is the preview of the file itself. A picture or video
 * fills the card; a PDF shows its first page once drawn (its type until then, and for good if it cannot be); any other
 * file shows its type. The whole name sits over the top edge, never cut: names that differ only at the end must
 * be told apart, and a phone has no tooltip to finish one. The size and where the file came from sit over the bottom,
 * and Save and Remove are buttons laid over the corner, always drawn (a hover-only control does not exist on a phone).
 * A plain tap anywhere else on the card opens the file in the app's viewer.
 *
 * The name and the details are in the card's flow with the face behind them, so a name too long for the card's ratio
 * makes the card taller (`overflow-clip`, unlike `hidden`, keeps that minimum). Over a picture the text is white on a
 * band exactly as tall as the text, which holds AA over a white picture in both themes (the theme's own scrim is too
 * light for that), and fades out only beyond it. Over the plain type surface it takes the theme's ink. */

const ROUND_BUTTON = "focus-outline pointer-events-auto grid size-11 flex-none place-items-center rounded-full outline-none transition-colors active:scale-[0.96] min-[701px]:size-9"

/** A round button laid over the card's corner, drawn for a picture or for the plain type surface behind it. */
export function cardButtonClass(onPicture: boolean): string {
  return `${ROUND_BUTTON} ${onPicture ? "bg-black/60 text-white hover:bg-black/80" : "bg-[var(--fill-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`
}

/** Behind the text over a picture, exactly as tall as the text. */
const PICTURE_BAND = "bg-black/60 text-white"
/** Between the two bands: the picture, with each band fading out into it. Its minimum keeps both fades off the text and a strip of the picture in view however long the name is. */
const PICTURE_WINDOW = "pointer-events-none relative min-h-16 flex-1 bg-[linear-gradient(to_bottom,rgb(0_0_0/0.6),transparent_2rem,transparent_calc(100%-2rem),rgb(0_0_0/0.6))]"

/** The face's focus ring goes round the whole card: drawn on the face it would be clipped by the card's corners. */
const CARD_RING = "has-[[data-file-card-open]:focus-visible]:outline-2 has-[[data-file-card-open]:focus-visible]:outline-offset-2 has-[[data-file-card-open]:focus-visible]:outline-[var(--focus)]"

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

/** The link that opens the file in the viewer, over the whole face of a file with no picture (and of a PDF until its first page is drawn, or for good if it cannot be). The type icon is the card's middle element, not part of the link. */
function TypeFace({ attachment, open }: Pick<CardProps, "attachment" | "open">) {
  return (
    <a
      href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      data-testid={`attachment-chip-${attachment.id}`}
      data-file-card-open
      aria-label={`Open ${attachment.filename}`}
      className="focus-outline block h-full w-full outline-none transition-colors hover:bg-[var(--fill-secondary)]"
    />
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
      data-file-card-open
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
  const url = api.workItemAttachmentUrl(attachment.workItemId, attachment.id)
  const pdf = gatewayFileKind(attachment.mime, attachment.filename) === "pdf"
  // The card is watched and measured, so the page is drawn at the card's own width and only once it is near the screen.
  const page = usePdfThumbnail({ enabled: pdf, url, size: attachment.bytes, target: card, fallbackWidth: PDF_FALLBACK_WIDTH })
  // A drawn page is a picture like any other: it drives the same bands, window, icon and buttons.
  const onPicture = previewable || (pdf && page.status === "ready")
  return (
    <li
      ref={card}
      data-testid={`attachment-row-${attachment.id}`}
      data-pdf-thumbnail={pdf ? page.status : undefined}
      className={`relative flex aspect-[1.618/1] w-full min-w-0 flex-col justify-between overflow-clip rounded-[16px] bg-[var(--fill-tertiary)] shadow-[var(--shadow-ambient)] min-[701px]:max-h-[380px] ${CARD_RING}`}
    >
      <div className="absolute inset-0">
        <CardFace {...props} page={pdf ? page : null} />
      </div>
      <div className={`pointer-events-none relative flex flex-none items-start gap-2 p-2 pl-3.5 ${onPicture ? PICTURE_BAND : ""}`}>
        <span
          data-testid={`attachment-title-${attachment.id}`}
          className={`min-w-0 flex-1 py-1.5 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere] ${onPicture ? "text-white" : "text-[var(--text-primary)]"}`}
        >
          {attachment.filename}
        </span>
        <SaveLink
          href={url}
          file={gatewayFileRef(url, attachment.filename, attachment.mime)}
          downloadName={attachment.filename}
          label={`Download ${attachment.filename}`}
          testId={`attachment-save-${attachment.id}`}
          className={cardButtonClass(onPicture)}
        >
          <Download size={16} aria-hidden />
        </SaveLink>
        {remove(onPicture)}
      </div>
      {onPicture ? <div aria-hidden data-testid={`attachment-window-${attachment.id}`} className={PICTURE_WINDOW} /> : (
        <FileTypeIcon mime={attachment.mime} name={attachment.filename} size={56} aria-hidden className="pointer-events-none relative my-2 flex-none self-center text-[var(--text-quaternary)]" />
      )}
      <div className={`pointer-events-none relative flex flex-none items-center gap-3 px-3.5 pb-2.5 pt-1.5 text-[11.5px] ${onPicture ? PICTURE_BAND : "text-[var(--text-tertiary)]"}`}>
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
