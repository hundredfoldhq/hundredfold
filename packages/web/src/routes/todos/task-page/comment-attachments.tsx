import { FileTypeIcon } from "@/lib/file-type-icon"
import { useOpenGatewayFile } from "@/components/chat/file-open-context"
import { gatewayFileRef } from "@/lib/gateway-file"
import { api, type WorkItemAttachmentWire } from "@/lib/api"
import { AttachmentTile, useAttachmentPreview } from "./attachment-preview"
import { formatBytes } from "./attachments"

/* The files a comment carries, inside its bubble: previewable ones as tiles that open a lightbox, the
 * rest as links to the in-app viewer. A file chip is on the page's own --bg with a hairline, so it
 * stands out from the bubble's fill, tinted or not. */

export function AttachmentChips({ attachments, workItemId }: { attachments: WorkItemAttachmentWire[]; workItemId: string }) {
  const preview = useAttachmentPreview()
  const openFile = useOpenGatewayFile()
  if (attachments.length === 0) return null
  const images = attachments.filter((attachment) => preview.canPreview(attachment))
  return (
    <div className="flex flex-wrap gap-2 pt-2.5">
      {attachments.map((attachment) =>
        preview.canPreview(attachment) ? (
          <AttachmentTile
            key={attachment.id}
            attachment={attachment}
            preview={preview}
            gallery={images}
            meta={formatBytes(attachment.bytes)}
            dense
            testId={`comment-attachment-${attachment.id}`}
          />
        ) : (
          <a
            key={attachment.id}
            href={api.workItemAttachmentUrl(workItemId, attachment.id)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              const file = gatewayFileRef(api.workItemAttachmentUrl(workItemId, attachment.id), attachment.filename, attachment.mime)
              if (file) openFile(file, event)
            }}
            data-testid={`comment-attachment-${attachment.id}`}
            className="focus-outline flex h-10 items-center gap-2 max-w-full rounded-[10px] border border-[var(--separator)] bg-[var(--bg)] pl-2 pr-3 text-[12.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-ambient)] outline-none"
          >
            <span className="grid size-6 flex-none place-items-center rounded-[7px] bg-[var(--fill-secondary)] text-[var(--text-tertiary)]">
              <FileTypeIcon mime={attachment.mime} name={attachment.filename} size={12} aria-hidden />
            </span>
            <span className="min-w-0 truncate">{attachment.filename}</span>
            <span className="flex-none text-[11px] font-normal text-[var(--text-secondary)]">{formatBytes(attachment.bytes)}</span>
          </a>
        ),
      )}
      {preview.lightbox}
    </div>
  )
}
