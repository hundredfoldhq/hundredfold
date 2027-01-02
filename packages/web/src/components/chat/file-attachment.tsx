import type { ReactNode } from 'react'
import { SaveLink } from '@/components/save-link'
import { buttonVariants } from '@/components/ui/button'
import { Download } from '@/components/ui/icon'
import { FileTypeIcon } from '@/lib/file-type-icon'
import { gatewayFileRef, type GatewayFileRef } from '@/lib/gateway-file'
import { useOpenGatewayFile, type OpenGatewayFile } from './file-open-context'

interface FileAttachmentProps {
  name: string
  size?: number
  mimeType?: string
  url: string
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const FACE = 'flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-md)] pl-3 pr-1 text-inherit no-underline max-md:min-h-11'

/** The icon and name of an attachment: a link to the file, opened in the app by a plain click, where the gateway serves it. */
function FaceTag({ file, open, children }: { file: GatewayFileRef | null; open: OpenGatewayFile; children: ReactNode }) {
  if (!file) return <div className={FACE}>{children}</div>
  return (
    <a
      href={file.url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="file-attachment-open"
      onClick={(event) => { open(file, event) }}
      className={`group/file outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${FACE}`}
    >
      {children}
    </a>
  )
}

/** A file in the thread, the same on either side of it: its kind, its name and size on one line, and a way to save it. */
export function FileAttachment({ name, size, mimeType, url }: FileAttachmentProps) {
  const file = gatewayFileRef(url, name, mimeType)
  const open = useOpenGatewayFile()
  return (
    <div data-file-attachment className="flex w-fit min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-md)] bg-surface-secondary pr-1 sm:max-w-[360px]">
      <FaceTag file={file} open={open}>
        <span aria-hidden="true" className="flex shrink-0 text-[var(--text-secondary)]"><FileTypeIcon mime={mimeType} name={name} size={16} /></span>
        <span className="min-w-0 truncate font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-primary)] group-hover/file:underline">{name}</span>
        {size != null && <span className="shrink-0 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">{formatFileSize(size)}</span>}
      </FaceTag>
      <SaveLink
        href={url}
        file={file}
        label={`Download ${name}`}
        downloadName={name}
        className={buttonVariants({ variant: 'ghost', size: 'icon-xs', className: 'size-11 text-[var(--text-secondary)] md:size-7' })}
      >
        <Download aria-hidden="true" className="size-3.5" />
      </SaveLink>
    </div>
  )
}
