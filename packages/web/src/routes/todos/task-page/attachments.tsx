import { useEffect, useRef, useState, type ReactNode } from "react"
import { useOpenGatewayFile } from "@/components/chat/file-open-context"
import { gatewayFileRef } from "@/lib/gateway-file"
import { Paperclip, Trash2 } from "@/components/ui/icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { useFileDrop } from "@/hooks/use-file-drop"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle, preloadDialogPopup } from "@/components/ui/dialog"
import { FileDropOverlay } from "@/components/ui/file-drop-overlay"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { useAttachmentPreview } from "./attachment-preview"
import { AttachmentCard, formatBytes } from "./attachment-card"

/* The Files tab: a paperclip that opens the picker, then one full-width card per file (attachment-card.tsx), the
 * file's own preview with its title, Save and Remove laid over it. Every file of the Todo is listed: those
 * attached to it directly, then those its comments carry, each of which says so and leads back to its comment. */

/* The other way in: the whole detail surface takes a file drag, so a drop on
 * any tab or on the props rail attaches exactly as the paperclip does. Drags that carry no files — a sub-task
 * reorder, a board card — pass straight through to whoever owns them. */

export function AttachmentDropSurface({
  className,
  onUpload,
  children,
}: {
  className: string
  onUpload: (files: File[]) => void
  children: ReactNode
}) {
  const { dragOver, droppedFiles, clearDroppedFiles, handlers } = useFileDrop()
  useEffect(() => {
    if (!droppedFiles) return
    clearDroppedFiles()
    onUpload(droppedFiles)
  }, [droppedFiles, clearDroppedFiles, onUpload])
  return (
    <div className={`relative ${className}`} {...handlers}>
      {children}
      {dragOver && <FileDropOverlay />}
    </div>
  )
}

/** The confirmation is a lazy popup: fetch it as the pointer, focus or a touch reaches the control, so it is there by the press. */
const warmConfirm = () => void preloadDialogPopup().catch(() => {})

export { formatBytes }

/** The files the tab lists as current — item and comment level alike, superseded versions left out. The tab badge shows this number. */
export function currentFileCount(attachments: WorkItemAttachmentWire[]): number {
  return attachments.filter((attachment) => !attachment.supersededBy).length
}

export function AttachmentsSection({
  attachments,
  onUpload,
  onRemove,
  onOpenComment,
}: {
  attachments: WorkItemAttachmentWire[]
  onUpload: (files: File[]) => void
  onRemove: (attachment: WorkItemAttachmentWire) => void
  /** Leads a comment file back to the comment that carries it. */
  onOpenComment?: (commentId: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const preview = useAttachmentPreview()
  const openFile = useOpenGatewayFile()
  const { attach, operatorControls } = useTodoCapabilities()
  const [removing, setRemoving] = useState<WorkItemAttachmentWire | null>(null)
  // A same-name re-attach supersedes the earlier row: the rows show the
  // current files, and the replaced versions wait in a collapsed list below
  // (still openable, removable — removing the current one brings the
  // previous version back). Files on the Todo itself and files on its comments
  // are listed apart, but their previews share one strip.
  const current = attachments.filter((attachment) => !attachment.supersededBy)
  const itemLevel = current.filter((attachment) => attachment.commentId === null)
  const commentLevel = current.filter((attachment) => attachment.commentId !== null)
  const earlierVersions = attachments.filter((attachment) => attachment.supersededBy)
  // The slideshow runs in the order the strip draws: the Todo's own files, then the comments'.
  const previewable = [...itemLevel, ...commentLevel].filter((attachment) => preview.canPreview(attachment))

  // A plain tap opens the file in the app's viewer (Save/Share is there); a modified or middle click is the link's own, a browser tab.
  const openAttachment = (attachment: WorkItemAttachmentWire, event: Parameters<typeof openFile>[1]) => {
    const file = gatewayFileRef(api.workItemAttachmentUrl(attachment.workItemId, attachment.id), attachment.filename, attachment.mime)
    if (file) openFile(file, event)
  }

  // A member can add to a Todo they can comment on, but the gateway has no member route that removes a file.
  // Always visible: a control that appears on hover does not exist on a phone. It asks before it removes.
  // On a card it is a round button over the preview; in the earlier-versions list it is a plain icon.
  const removeButton = (attachment: WorkItemAttachmentWire, tone: "picture" | "surface" | "plain" = "plain") => !operatorControls ? null : (
    <button
      type="button"
      aria-label={`Remove ${attachment.filename}`}
      data-testid={`attachment-remove-${attachment.id}`}
      onClick={() => setRemoving(attachment)}
      onPointerEnter={warmConfirm}
      onFocus={warmConfirm}
      onTouchStart={warmConfirm}
      className={`focus-outline pointer-events-auto grid size-11 flex-none place-items-center outline-none transition-colors min-[701px]:size-9 ${
        tone === "picture"
          ? "rounded-full bg-[var(--scrim)] text-white hover:bg-[var(--scrim)]/80"
          : tone === "surface"
            ? "rounded-full bg-[var(--fill-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            : "rounded-md text-[var(--text-quaternary)] hover:text-[var(--text-secondary)]"
      }`}
    >
      <Trash2 size={14} aria-hidden />
    </button>
  )

  const commentLink = (attachment: WorkItemAttachmentWire, onPicture = false) => {
    const commentId = attachment.commentId
    if (commentId === null) return null
    const label = "From a comment"
    const ink = onPicture ? "text-white" : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
    return onOpenComment ? (
      <button
        type="button"
        data-testid={`attachment-comment-link-${attachment.id}`}
        aria-label={`Go to the comment that carries ${attachment.filename}`}
        onClick={() => onOpenComment(commentId)}
        className={`focus-outline rounded text-[11.5px] font-medium underline underline-offset-2 outline-none max-[700px]:min-h-[34px] ${ink}`}
      >
        {label}
      </button>
    ) : (
      <span className="text-[11.5px]">{label}</span>
    )
  }

  // One file, one full-width card: the file's own preview with its whole name, size and source over it.
  const renderCard = (attachment: WorkItemAttachmentWire) => {
    const hasPicture = preview.canPreview(attachment)
    return (
      <AttachmentCard
        key={attachment.id}
        attachment={attachment}
        preview={preview}
        gallery={previewable}
        previewable={hasPicture}
        open={(event) => openAttachment(attachment, event)}
        remove={removeButton(attachment, hasPicture ? "picture" : "surface")}
        source={commentLink(attachment, hasPicture)}
      />
    )
  }

  return (
    <section data-testid="task-attachments" className="mt-2 flex flex-col gap-3">
      {attach && (
        <div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Attach a file"
            data-testid="attachment-add"
            onClick={() => inputRef.current?.click()}
            className="-ml-2 flex-none text-[var(--text-quaternary)]"
          >
            <Paperclip size={15} aria-hidden />
          </Button>
        </div>
      )}
      {itemLevel.length > 0 && (
        <ul data-testid="attachment-strip" className="flex w-full min-w-0 flex-col gap-3">
          {itemLevel.map((attachment) => renderCard(attachment))}
        </ul>
      )}
      {commentLevel.length > 0 && (
        <div data-testid="attachment-comment-files" className="flex w-full min-w-0 flex-col gap-2">
          <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--text-quaternary)]">From comments</h3>
          <ul className="flex w-full min-w-0 flex-col gap-3">
            {commentLevel.map((attachment) => renderCard(attachment))}
          </ul>
        </div>
      )}
      {earlierVersions.length > 0 && (
        <details data-testid="attachment-earlier-versions" className="text-[12.5px] text-[var(--text-tertiary)]">
          <summary className="focus-outline cursor-pointer rounded-md outline-none">Earlier versions ({earlierVersions.length})</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {earlierVersions.map((attachment) => (
              <li key={attachment.id} className="flex items-center gap-2" data-testid={`attachment-earlier-${attachment.id}`}>
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <a
                    href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(event) => openAttachment(attachment, event)}
                    aria-label={`Open earlier version of ${attachment.filename}`}
                    className="focus-outline min-w-0 rounded-md text-[var(--text-secondary)] outline-none [overflow-wrap:anywhere] hover:text-[var(--text-primary)]"
                  >
                    {attachment.filename}
                  </a>
                  <span className="flex-none">
                    {formatBytes(attachment.bytes)} · {new Date(attachment.createdAt).toLocaleString()}
                  </span>
                  {commentLink(attachment)}
                </div>
                {removeButton(attachment)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden
        data-testid="attachment-file-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ""
          if (files.length > 0) onUpload(files)
        }}
      />
      {preview.lightbox}
      <RemoveAttachmentDialog
        attachment={removing}
        restores={removing !== null && !removing.supersededBy && (removing.earlierVersions?.length ?? 0) > 0}
        onCancel={() => setRemoving(null)}
        onConfirm={(attachment) => {
          setRemoving(null)
          onRemove(attachment)
        }}
      />
    </section>
  )
}

/** Removing a file cannot be taken back from the page, so it names the file and says what the removal does to its versions before anything leaves. */
function RemoveAttachmentDialog({
  attachment,
  restores,
  onCancel,
  onConfirm,
}: {
  attachment: WorkItemAttachmentWire | null
  restores: boolean
  onCancel: () => void
  onConfirm: (attachment: WorkItemAttachmentWire) => void
}) {
  return (
    <Dialog open={attachment !== null} onOpenChange={(next) => { if (!next) onCancel() }}>
      <DialogContent className="max-w-[380px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false}>
        <DialogTitle className="[overflow-wrap:anywhere]">Remove “{attachment?.filename}”?</DialogTitle>
        <DialogDescription>
          {restores
            ? "This version leaves the Todo, and the previous version becomes the current file again."
            : "It leaves the Todo's files for good."}
        </DialogDescription>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel} data-testid="attachment-remove-cancel">
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            autoFocus
            onClick={() => attachment && onConfirm(attachment)}
            data-testid="attachment-remove-confirm"
          >
            Remove
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
