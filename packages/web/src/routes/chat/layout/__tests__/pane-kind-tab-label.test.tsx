import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { FileAttachment } from '@/components/chat/file-attachment'
import { gatewayFileRef } from '@/lib/gateway-file'
import { fileTabId } from '../file-tab'
import { PaneKindTabLabel } from '../pane-kind-tab-label'
import { TabLead } from '../pane-tab-face'
import { viewTabId } from '../view-tab'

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

  it('draws an extensionless view tab by the type its opener noted, and by its name when none was', () => {
    const file = gatewayFileRef('/api/work-items/w1/attachments/a1', 'PDF a1', 'application/pdf')!
    const id = viewTabId(file)
    const { container } = render(<PaneKindTabLabel kind="view" title="PDF a1" active focused={false} tabId={id} />)
    expect(container.querySelector('svg')?.getAttribute('data-icon')).toBe('FilePdf')
    expect(tabGlyph('view', 'Screenshot')).toBe('FileBlank')
  })

  it('draws a legacy picture tab as an image', () => {
    const { container } = render(<PaneKindTabLabel kind="view" title="Image" active focused={false} tabId="image:url=%2Fapi%2Ffiles%2Fleg1" />)
    expect(container.querySelector('svg')?.getAttribute('data-icon')).toBe('FileImage')
  })

  it.each([
    ['file', fileTabId({ path: '/work/report.pdf', sessionId: null }), 'report.pdf'],
    ['view', viewTabId({ url: '/api/files/p1', name: 'photo.png' }), 'photo.png'],
    ['file', fileTabId({ path: 'docs/README.md', sessionId: null }), 'README.md'],
  ] as const)('shows the same glyph in the preview card heading as on the %s tab (%s)', (kind, tabId, title) => {
    const label = render(<PaneKindTabLabel kind={kind} title={title} active focused={false} tabId={tabId} />)
    const tab = label.container.querySelector('svg')?.getAttribute('data-icon')
    label.unmount()
    const lead = render(<TabLead tabId={tabId} active />)
    expect(lead.container.querySelector('svg')?.getAttribute('data-icon')).toBe(tab)
    expect(tab).not.toBe('FileText')
  })

  it('keeps a kind with no file behind it on its own glyph', () => {
    const { container } = render(<PaneKindTabLabel kind="new-chat" title="New chat" active focused={false} />)
    expect(container.querySelector('svg')?.getAttribute('data-icon')).toBe('SquarePen')
  })
})
