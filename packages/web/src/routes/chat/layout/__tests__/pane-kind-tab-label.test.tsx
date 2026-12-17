import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { FileAttachment } from '@/components/chat/file-attachment'
import { PaneKindTabLabel } from '../pane-kind-tab-label'

vi.mock('@/lib/todo-preview', () => ({ useTodoPreview: () => ({ data: undefined }) }))

function tabGlyph(kind: 'file' | 'view', title: string): string | null {
  const { container, unmount } = render(<PaneKindTabLabel kind={kind} title={title} active focused={false} />)
  const glyph = container.querySelector('svg')?.getAttribute('data-icon') ?? null
  unmount()
  return glyph
}

function attachmentGlyph(name: string, mimeType?: string): string | null {
  const { container, unmount } = render(<MemoryRouter><FileAttachment name={name} mimeType={mimeType} url={`/api/files/abc`} isUser={false} /></MemoryRouter>)
  const glyph = container.querySelector('svg[data-icon^="File"], svg[data-icon="Image"]')?.getAttribute('data-icon') ?? null
  unmount()
  return glyph
}

describe('PaneKindTabLabel file glyphs', () => {
  const cases: Array<[string, string, string]> = [
    ['Markdown', 'README.md', 'FileMd'],
    ['an image', 'shot.png', 'FileImage'],
    ['a PDF', 'report.pdf', 'FilePdf'],
    ['source code', 'main.ts', 'FileCode'],
    ['an archive', 'logs.zip', 'FileArchive'],
    ['an unknown extension', 'blob.xyz', 'FileBlank'],
  ]

  it.each(cases)('draws %s with its own glyph on a view tab and on a file tab', (_label, name, glyph) => {
    expect(tabGlyph('view', name)).toBe(glyph)
    expect(tabGlyph('file', name)).toBe(glyph)
  })

  it.each(cases)('draws %s as an attachment in a comment does', (_label, name) => {
    expect(tabGlyph('view', name)).toBe(attachmentGlyph(name))
  })

  it('keeps a kind with no file behind it on its own glyph', () => {
    const { container } = render(<PaneKindTabLabel kind="new-chat" title="New chat" active focused={false} />)
    expect(container.querySelector('svg')?.getAttribute('data-icon')).toBe('SquarePen')
  })
})
