import React from 'react'
import { SaveLink } from '@/components/save-link'
import { FileTypeIcon } from '@/lib/file-type-icon'
import { gatewayFileRef, type GatewayFileRef } from '@/lib/gateway-file'
import { useOpenGatewayFile, type OpenGatewayFile } from './file-open-context'

interface FileAttachmentProps {
  name: string
  size?: number
  mimeType?: string
  url: string
  isUser: boolean
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The icon and name of an attachment: a link to the file, opened in the app by a plain click, where the gateway serves it. */
function FaceTag({ file, open, children }: { file: GatewayFileRef | null; open: OpenGatewayFile; children: React.ReactNode }) {
  const face: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flex: 1, minWidth: 0, color: 'inherit', textDecoration: 'none' }
  if (!file) return <div style={face}>{children}</div>
  return (
    <a
      href={file.url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="file-attachment-open"
      onClick={(event) => { open(file, event) }}
      style={face}
    >
      {children}
    </a>
  )
}

export function FileAttachment({ name, size, mimeType, url, isUser }: FileAttachmentProps) {
  const file = gatewayFileRef(url, name, mimeType)
  const open = useOpenGatewayFile()
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      padding: 'var(--space-3) var(--space-4)',
      borderRadius: 'var(--radius-lg)',
      background: isUser ? 'var(--accent)' : 'var(--surface-secondary)',
      border: 'none',
      boxShadow: 'none',
      maxWidth: 280,
      minWidth: 180,
    }}>
      {/* The file's face: opens it inside the app when the gateway serves it. */}
      <FaceTag file={file} open={open}>
      <div style={{
        width: 36,
        height: 36,
        borderRadius: 'var(--radius-sm)',
        background: isUser ? 'color-mix(in srgb, var(--accent-contrast) 15%, transparent)' : 'var(--fill-tertiary)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        color: isUser ? 'var(--accent-contrast)' : 'var(--text-secondary)',
      }}>
        <FileTypeIcon mime={mimeType} name={name} size={18} />
      </div>

      {/* Name + size */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          fontSize: 'var(--text-footnote)',
          fontWeight: 'var(--weight-medium)',
          color: isUser ? 'var(--accent-contrast)' : 'var(--text-primary)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}>
          {name}
        </div>
        {size != null && (
          <div style={{
            fontSize: 'var(--text-caption2)',
            color: isUser ? 'color-mix(in srgb, var(--accent-contrast) 60%, transparent)' : 'var(--text-tertiary)',
            marginTop: 2,
          }}>
            {formatFileSize(size)}
          </div>
        )}
      </div>

      </FaceTag>

      {/* Download button */}
      <SaveLink
        href={url}
        file={file}
        label={`Download ${name}`}
        downloadName={name}
        style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          background: isUser ? 'color-mix(in srgb, var(--accent-contrast) 15%, transparent)' : 'var(--fill-secondary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          color: isUser ? 'var(--accent-contrast)' : 'var(--text-secondary)',
          textDecoration: 'none',
        }}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
      </SaveLink>
    </div>
  )
}
