import type { MouseEvent, ReactNode } from "react"
import { SaveLink } from "@/components/save-link"
import { Download } from "@/components/ui/icon"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { gatewayFileRef } from "@/lib/gateway-file"
import { AttachmentTile, type AttachmentPreview } from "./attachment-preview"

/* One file of the Files tab: a full-width rounded card that is the preview of the file itself. A picture or video
 * fills the card; any other file shows its type until a first-page preview exists for it (the PDF thumbnail slots
 * in here, as `previewable`). The whole name sits over the top edge, never cut: names that differ only at the end must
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
  remove: ReactNode
  /** "From a comment", or nothing for a file on the Todo itself. */
  source: ReactNode
}

/** The card's face: the picture (a tile that opens the viewer), or a link that does, behind the file's type. */
function CardFace({ attachment, preview, gallery, previewable, open }: Omit<CardProps, "remove" | "source">) {
  if (previewable) return <AttachmentTile attachment={attachment} preview={preview} gallery={gallery} fill />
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

export function AttachmentCard(props: CardProps) {
  const { attachment, previewable, remove, source } = props
  const url = api.workItemAttachmentUrl(attachment.workItemId, attachment.id)
  return (
    <li
      data-testid={`attachment-row-${attachment.id}`}
      className={`relative flex aspect-[1.618/1] w-full min-w-0 flex-col justify-between overflow-clip rounded-[16px] bg-[var(--fill-tertiary)] shadow-[var(--shadow-ambient)] min-[701px]:max-h-[380px] ${CARD_RING}`}
    >
      <div className="absolute inset-0">
        <CardFace {...props} />
      </div>
      <div className={`pointer-events-none relative flex flex-none items-start gap-2 p-2 pl-3.5 ${previewable ? PICTURE_BAND : ""}`}>
        <span
          data-testid={`attachment-title-${attachment.id}`}
          className={`min-w-0 flex-1 py-1.5 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere] ${previewable ? "text-white" : "text-[var(--text-primary)]"}`}
        >
          {attachment.filename}
        </span>
        <SaveLink
          href={url}
          file={gatewayFileRef(url, attachment.filename, attachment.mime)}
          downloadName={attachment.filename}
          label={`Download ${attachment.filename}`}
          testId={`attachment-save-${attachment.id}`}
          className={cardButtonClass(previewable)}
        >
          <Download size={16} aria-hidden />
        </SaveLink>
        {remove}
      </div>
      {previewable ? <div aria-hidden data-testid={`attachment-window-${attachment.id}`} className={PICTURE_WINDOW} /> : (
        <FileTypeIcon mime={attachment.mime} name={attachment.filename} size={56} aria-hidden className="pointer-events-none relative my-2 flex-none self-center text-[var(--text-quaternary)]" />
      )}
      <div className={`pointer-events-none relative flex flex-none items-center gap-3 px-3.5 pb-2.5 pt-1.5 text-[11.5px] ${previewable ? PICTURE_BAND : "text-[var(--text-tertiary)]"}`}>
        <span data-testid={`attachment-size-${attachment.id}`}>{formatBytes(attachment.bytes)}</span>
        <span className="pointer-events-auto">{source}</span>
      </div>
    </li>
  )
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
