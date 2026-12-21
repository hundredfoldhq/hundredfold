import { useMemo, useState, type MouseEvent, type ReactNode } from "react"
import { Download } from "@/components/ui/icon"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { gatewayFileRef } from "@/lib/gateway-file"
import { canSaveFiles, saveGatewayFile } from "@/lib/save-gateway-file"
import { AttachmentTile, type AttachmentPreview } from "./attachment-preview"

/* One file of the Files tab: a full-width rounded card that is the preview of the file itself. A picture or video
 * fills the card; any other file shows its type until a first-page preview exists for it (the PDF thumbnail slots
 * in here, as `previewable`). The title sits over the top edge (three lines at most, the full name in its tooltip and the card's label), the size and where the file came from over the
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
  remove: ReactNode
  /** "From a comment", or nothing for a file on the Todo itself. */
  source: ReactNode
}

/** The card's face: the picture (a tile that opens the viewer), or the file's type as a link that does. */
function CardFace({ attachment, preview, gallery, previewable, open }: Omit<CardProps, "remove" | "source">) {
  if (previewable) return <AttachmentTile attachment={attachment} preview={preview} gallery={gallery} fill />
  return (
    <a
      href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      data-testid={`attachment-chip-${attachment.id}`}
      aria-label={`Open ${attachment.filename}`}
      className="focus-outline grid h-full w-full place-items-center pb-6 pt-[72px] text-[var(--text-quaternary)] outline-none transition-colors hover:bg-[var(--fill-secondary)]"
    >
      <FileTypeIcon mime={attachment.mime} name={attachment.filename} size={56} aria-hidden />
    </a>
  )
}

export function AttachmentCard(props: CardProps) {
  const { attachment, previewable, remove, source } = props
  return (
    <li
      data-testid={`attachment-row-${attachment.id}`}
      className="relative aspect-[1.618/1] w-full min-w-0 overflow-hidden rounded-[16px] bg-[var(--fill-tertiary)] shadow-[var(--shadow-ambient)] min-[701px]:max-h-[380px]"
    >
      <CardFace {...props} />
      <div className={`pointer-events-none absolute inset-x-0 top-0 flex items-start gap-2 p-2 pl-3.5 ${previewable ? "bg-gradient-to-b from-[var(--scrim)] via-[var(--scrim)] to-transparent pb-7" : ""}`}>
        <span
          data-testid={`attachment-title-${attachment.id}`}
          title={attachment.filename}
          className={`line-clamp-3 min-w-0 flex-1 pt-1.5 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere] ${previewable ? "text-white" : "text-[var(--text-primary)]"}`}
        >
          {attachment.filename}
        </span>
        <SaveControl attachment={attachment} onPicture={previewable} />
        {remove}
      </div>
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-3 px-3.5 pb-2.5 pt-8 text-[11.5px] ${previewable ? "bg-gradient-to-t from-[var(--scrim)] to-transparent text-white" : "text-[var(--text-tertiary)]"}`}>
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
