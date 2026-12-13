import React from 'react'
import { SaveLink } from '@/components/save-link'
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

export function fileIcon(mimeType?: string, name?: string): React.ReactNode {
  const ext = name?.split('.').pop()?.toLowerCase() || ''
  const isPdf = mimeType === 'application/pdf' || ext === 'pdf'
  const isDoc = ['doc', 'docx'].includes(ext) || mimeType?.includes('wordprocessingml')
  const isText = ['txt', 'csv', 'json', 'md'].includes(ext) || mimeType?.startsWith('text/')
  const isArchive = ['zip', 'tar', 'gz', 'rar', '7z'].includes(ext)

  if (isPdf) return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="9" y1="15" x2="15" y2="15" />
    </svg>
  )
  if (isDoc) return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <polyline points="10 9 9 9 8 9" />
    </svg>
  )
  if (isText) return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  )
  if (isArchive) return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 8v13H3V8" />
      <path d="M1 3h22v5H1z" />
      <path d="M10 12h4" />
    </svg>
  )
  // Generic file
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
      <polyline points="13 2 13 9 20 9" />
    </svg>
  )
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
  const file = gatewayFileRef(url, name)
  const open = useOpenGatewayFile()
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      padding: 'var(--space-3) var(--space-4)',
      borderRadius: 'var(--radius-lg)',
      background: isUser ? 'var(--accent)' : 'var(--material-thin)',
      border: 'none',
      boxShadow: isUser ? 'none' : 'var(--shadow-subtle)',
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
        {fileIcon(mimeType, name)}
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
            marginTop: 1,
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
