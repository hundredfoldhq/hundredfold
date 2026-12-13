import { useEffect, useRef, type ReactNode } from "react"
import { useOpenGatewayFile } from "@/components/chat/file-open-context"
import { gatewayFileRef } from "@/lib/gateway-file"
import { FileText, Image as ImageIcon, Paperclip, X } from "@/components/ui/icon"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { useFileDrop } from "@/hooks/use-file-drop"
import { Button } from "@/components/ui/button"
import { FileDropOverlay } from "@/components/ui/file-drop-overlay"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { AttachmentTile, isImageMime, useAttachmentPreview } from "./attachment-preview"

/* Todos v2 — attachments are one quiet action under the description, not a
 * titled section: a paperclip that opens the picker, and whatever is already
 * attached riding beside it as chips. Previewable files reuse the same dense
 * tile the activity feed renders, so the page speaks one visual language about
 * an attachment wherever it appears. Item-level only — comment-level
 * attachments belong to their comment in the feed. */

/* The other way in: the whole detail surface takes a file drag, so a drop over
 * the description, the sub-tasks, the props rail or the activity feed attaches
 * exactly as the paperclip does. Drags that carry no files — a sub-task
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

export function AttachmentsSection({
  attachments,
  onUpload,
  onRemove,
}: {
  attachments: WorkItemAttachmentWire[]
  onUpload: (files: File[]) => void
  onRemove: (attachment: WorkItemAttachmentWire) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const preview = useAttachmentPreview()
  const openFile = useOpenGatewayFile()
  const { attach, operatorControls } = useTodoCapabilities()
  // A same-name re-attach supersedes the earlier row: the strip shows the
  // current files, and the replaced versions wait in a collapsed list below
  // (still openable, removable — removing the current one brings the
  // previous version back).
  const itemRows = attachments.filter((attachment) => attachment.commentId === null)
  const itemLevel = itemRows.filter((attachment) => !attachment.supersededBy)
  const earlierVersions = itemRows.filter((attachment) => attachment.supersededBy)
  const previewable = itemLevel.filter((attachment) => preview.canPreview(attachment))

  // A plain tap opens the file in the app's viewer (Save/Share is there); a modified or middle click is the link's own, a browser tab.
  const openAttachment = (attachment: WorkItemAttachmentWire, event: Parameters<typeof openFile>[1]) => {
    const file = gatewayFileRef(api.workItemAttachmentUrl(attachment.workItemId, attachment.id), attachment.filename)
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
          {itemLevel.map((attachment) =>
            preview.canPreview(attachment) ? (
              <AttachmentTile
                key={attachment.id}
                attachment={attachment}
                preview={preview}
                gallery={previewable}
                dense
                action={removeButton(
                  attachment,
                  "absolute right-1 top-1 size-[34px] rounded-full bg-[var(--material-thick-opaque)] text-[var(--text-secondary)] shadow-[var(--shadow-subtle)] hover:text-[var(--text-primary)] group-hover/tile:opacity-100",
                )}
              />
            ) : (
              <div
                key={attachment.id}
                className="group/att flex h-10 items-center gap-2 rounded-[10px] bg-[var(--fill-tertiary)] px-2 shadow-[var(--shadow-ambient)]"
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
                    {isImageMime(attachment.mime) ? <ImageIcon size={12} aria-hidden /> : <FileText size={12} aria-hidden />}
                  </span>
                  <span className="max-w-[160px] truncate text-[12.5px] font-medium text-[var(--text-primary)]">{attachment.filename}</span>
                </a>
                {removeButton(attachment, "size-[34px] flex-none rounded-md text-[var(--text-quaternary)] hover:text-[var(--text-secondary)] group-hover/att:opacity-100")}
              </div>
            ),
          )}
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
