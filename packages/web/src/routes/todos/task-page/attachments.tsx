import { useEffect, useRef, type ReactNode } from "react"
import { useOpenGatewayFile } from "@/components/chat/file-open-context"
import { gatewayFileRef } from "@/lib/gateway-file"
import { Paperclip, X } from "@/components/ui/icon"
import { FileTypeIcon } from "@/lib/file-type-icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { useFileDrop } from "@/hooks/use-file-drop"
import { Button } from "@/components/ui/button"
import { FileDropOverlay } from "@/components/ui/file-drop-overlay"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { AttachmentTile, useAttachmentPreview } from "./attachment-preview"

/* The Files tab: a paperclip that opens the picker, and whatever is already
 * attached riding beside it as chips. Previewable files reuse the same dense
 * tile the Comments tab renders, so the page speaks one visual language about
 * an attachment wherever it appears. Every file of the Todo is listed: those
 * attached to it directly, then those its comments carry, each of which says so
 * and leads back to its comment. */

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

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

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
  // A same-name re-attach supersedes the earlier row: the strips show the
  // current files, and the replaced versions wait in a collapsed list below
  // (still openable, removable — removing the current one brings the
  // previous version back). Files on the Todo itself and files on its comments
  // are listed apart, but in one gallery.
  const current = attachments.filter((attachment) => !attachment.supersededBy)
  const itemLevel = current.filter((attachment) => attachment.commentId === null)
  const commentLevel = current.filter((attachment) => attachment.commentId !== null)
  const earlierVersions = attachments.filter((attachment) => attachment.supersededBy)
  // The slideshow runs in the order the strips draw: the Todo's own files, then the comments'.
  const previewable = [...itemLevel, ...commentLevel].filter((attachment) => preview.canPreview(attachment))

  // A plain tap opens the file in the app's viewer (Save/Share is there); a modified or middle click is the link's own, a browser tab.
  const openAttachment = (attachment: WorkItemAttachmentWire, event: Parameters<typeof openFile>[1]) => {
    const file = gatewayFileRef(api.workItemAttachmentUrl(attachment.workItemId, attachment.id), attachment.filename, attachment.mime)
    if (file) openFile(file, event)
  }

  // A member can add to a Todo they can comment on, but the gateway has no member route that removes a file.
  const removeButton = (attachment: WorkItemAttachmentWire, className: string) => !operatorControls ? null : (
    <button
      type="button"
      aria-label={`Remove ${attachment.filename}`}
      data-testid={`attachment-remove-${attachment.id}`}
      onClick={() => onRemove(attachment)}
      className={`focus-outline grid place-items-center opacity-0 outline-none transition-opacity focus-visible:opacity-100 ${className}`}
    >
      <X size={12} aria-hidden />
    </button>
  )

  const commentLink = (attachment: WorkItemAttachmentWire, className = "") => {
    const commentId = attachment.commentId
    if (commentId === null) return null
    const label = "From a comment"
    return onOpenComment ? (
      <button
        type="button"
        data-testid={`attachment-comment-link-${attachment.id}`}
        aria-label={`Go to the comment that carries ${attachment.filename}`}
        onClick={() => onOpenComment(commentId)}
        className={`focus-outline rounded text-[11.5px] font-medium text-[var(--text-tertiary)] underline-offset-2 outline-none hover:text-[var(--text-primary)] hover:underline max-[700px]:min-h-[34px] ${className}`}
      >
        {label}
      </button>
    ) : (
      <span className={`text-[11.5px] text-[var(--text-quaternary)] ${className}`}>{label}</span>
    )
  }

  const renderFile = (attachment: WorkItemAttachmentWire) =>
    preview.canPreview(attachment) ? (
      <AttachmentTile
        key={attachment.id}
        attachment={attachment}
        preview={preview}
        gallery={previewable}
        dense
        action={removeButton(
          attachment,
          "absolute right-1 top-1 size-[34px] rounded-full bg-overlay text-[var(--text-secondary)] shadow-[var(--shadow-subtle)] hover:text-[var(--text-primary)] group-hover/tile:opacity-100",
        )}
      />
    ) : (
      <div
        key={attachment.id}
        className="group/att flex h-10 max-w-full items-center gap-2 rounded-[10px] bg-[var(--fill-tertiary)] px-2 shadow-[var(--shadow-ambient)]"
      >
        <a
          href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => openAttachment(attachment, event)}
          data-testid={`attachment-chip-${attachment.id}`}
          aria-label={`Open ${attachment.filename}`}
          className="focus-outline flex min-w-0 items-center gap-2 rounded-lg outline-none"
        >
          <span className="grid size-6 flex-none place-items-center rounded-[7px] bg-[var(--fill-secondary)] text-[var(--text-tertiary)]">
            <FileTypeIcon mime={attachment.mime} name={attachment.filename} size={12} aria-hidden />
          </span>
          <span className="max-w-[160px] truncate text-[12.5px] font-medium text-[var(--text-primary)]">{attachment.filename}</span>
        </a>
        {removeButton(attachment, "size-[34px] flex-none rounded-md text-[var(--text-quaternary)] hover:text-[var(--text-secondary)] group-hover/att:opacity-100")}
      </div>
    )

  return (
    <section data-testid="task-attachments" className="mt-2 flex flex-wrap items-center gap-2">
      {attach && <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Attach a file"
        data-testid="attachment-add"
        onClick={() => inputRef.current?.click()}
        className="-ml-2 flex-none text-[var(--text-quaternary)]"
      >
        <Paperclip size={15} aria-hidden />
      </Button>}
      {itemLevel.length > 0 && (
        <div data-testid="attachment-strip" className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {itemLevel.map((attachment) => renderFile(attachment))}
        </div>
      )}
      {commentLevel.length > 0 && (
        <div data-testid="attachment-comment-files" className="flex basis-full flex-col gap-2">
          <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-[var(--text-quaternary)]">From comments</h3>
          <div className="flex min-w-0 flex-wrap items-start gap-3">
            {commentLevel.map((attachment) => (
              <div key={attachment.id} data-testid={`attachment-comment-file-${attachment.id}`} className="flex min-w-0 flex-col items-start gap-1">
                {renderFile(attachment)}
                {commentLink(attachment, "ml-0.5")}
              </div>
            ))}
          </div>
        </div>
      )}
      {earlierVersions.length > 0 && (
        <details data-testid="attachment-earlier-versions" className="basis-full text-[12.5px] text-[var(--text-tertiary)]">
          <summary className="focus-outline cursor-pointer rounded-md outline-none">Earlier versions ({earlierVersions.length})</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {earlierVersions.map((attachment) => (
              <li key={attachment.id} className="group/att flex items-center gap-2" data-testid={`attachment-earlier-${attachment.id}`}>
                <a
                  href={api.workItemAttachmentUrl(attachment.workItemId, attachment.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => openAttachment(attachment, event)}
                  aria-label={`Open earlier version of ${attachment.filename}`}
                  className="focus-outline min-w-0 truncate rounded-md text-[var(--text-secondary)] outline-none hover:text-[var(--text-primary)]"
                >
                  {attachment.filename}
                </a>
                <span className="flex-none">
                  {formatBytes(attachment.bytes)} · {new Date(attachment.createdAt).toLocaleString()}
                </span>
                {commentLink(attachment, "flex-none")}
                {removeButton(attachment, "size-[34px] flex-none rounded-md text-[var(--text-quaternary)] hover:text-[var(--text-secondary)] group-hover/att:opacity-100")}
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
    </section>
  )
}
