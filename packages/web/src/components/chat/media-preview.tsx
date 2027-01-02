import type { MediaAttachment } from '@/lib/conversations'
import { Button } from '@/components/ui/button'
import { X } from '@/components/ui/icon'
import { FileTypeIcon } from '@/lib/file-type-icon'

interface MediaPreviewProps {
  attachments: MediaAttachment[]
  onRemove: (index: number) => void
}

const STRIP = 'flex shrink-0 items-center rounded-[var(--radius-md)] bg-surface-secondary'

/** A picture waiting in the composer: its thumbnail, with the way to take it out in the corner. The press target is larger than the disc it draws. */
function PicturePreview({ picture, onRemove }: { picture: MediaAttachment; onRemove: () => void }) {
  return (
    <div className={`relative size-14 overflow-hidden ${STRIP}`}>
      <img src={picture.url} alt={picture.name || 'Preview'} className="size-full object-cover" />
      <Button variant="ghost" size="icon-xs" aria-label="Remove attachment" onClick={onRemove} className="absolute right-0 top-0 size-9 items-start justify-end rounded-none p-1 hover:bg-transparent data-[hovered=true]:bg-transparent md:size-9">
        <span className="grid size-5 place-items-center rounded-full bg-overlay text-[var(--text-primary)] shadow-overlay"><X aria-hidden="true" className="size-2.5" /></span>
      </Button>
    </div>
  )
}

/** Any other file, as it will look in the thread, with Remove where its Download will be. */
function FilePreview({ file, onRemove }: { file: MediaAttachment; onRemove: () => void }) {
  return (
    <div title={file.name} className={`max-w-[240px] gap-1 pr-1 ${STRIP}`}>
      <span className="flex min-h-9 min-w-0 items-center gap-2 pl-3 max-md:min-h-11">
        <span aria-hidden="true" className="flex shrink-0 text-[var(--text-secondary)]"><FileTypeIcon mime={file.mimeType} name={file.name} size={16} /></span>
        <span className="min-w-0 truncate font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-primary)]">{file.name || file.type}</span>
      </span>
      <Button variant="ghost" size="icon-xs" aria-label="Remove attachment" onClick={onRemove} className="size-11 text-[var(--text-secondary)] md:size-7">
        <X aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  )
}

/** What the composer will send with the message. */
export function MediaPreview({ attachments, onRemove }: MediaPreviewProps) {
  if (attachments.length === 0) return null
  return (
    <div className="flex items-end gap-2 overflow-x-auto overflow-y-hidden px-[var(--space-3)] py-[var(--space-2)]">
      {attachments.map((att, i) => att.type === 'image'
        ? <PicturePreview key={i} picture={att} onRemove={() => onRemove(i)} />
        : <FilePreview key={i} file={att} onRemove={() => onRemove(i)} />)}
    </div>
  )
}
