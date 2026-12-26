import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileView } from '../chat/file-view'
import { ContextMarkdown } from '../decisions/decision-markdown'
import { GatewayFileView } from '../gateway-file-view'
import { MarkdownView } from '../markdown-view'
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'

// The real markdown renderer: what level each of a document's headings is announced at.
vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'light' }) }))

let restore: (() => void) | null = null
afterEach(() => {
  restore?.()
  restore = null
})

function serve(respond: () => Response) {
  const transport: GatewayTransport = {
    profile: { id: 'browser:http://localhost', origin: 'http://localhost' },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error('unused') },
    request: async () => respond(),
    navigate: () => {},
  }
  restore = installGatewayTransport(transport)
}

const levelOne = () => screen.queryAllByRole('heading', { level: 1 }).map((heading) => heading.textContent)

describe('a document with footnotes', () => {
  const content = 'A claim[^1].\n\n## Part\n\n[^1]: note\n'

  it.each([
    { underPageTitle: false, level: 2 },
    { underPageTitle: true, level: 3 },
  ])('labels them out of sight (under a page title: $underPageTitle)', ({ underPageTitle, level }) => {
    render(<MarkdownView content={content} isDark underPageTitle={underPageTitle} />)

    const label = screen.getByRole('heading', { level, name: 'Footnotes' })
    expect(label.className).toBe('sr-only')
    // The footnote references are described by it.
    expect(label.id).toBe('footnote-label')
    // A heading the document wrote itself is drawn as before.
    expect(screen.getByRole('heading', { name: 'Part' }).className).not.toContain('sr-only')
  })
})

describe('a markdown file with a `#` heading of its own', () => {
  it('has the file name as the only level-1 heading in the file viewer', async () => {
    serve(() => new Response('# Body', { status: 200, headers: { 'content-type': 'text/markdown' } }))
    render(<GatewayFileView file={{ url: '/api/files/f1', name: 'doc.md' }} />)

    expect(await screen.findByRole('heading', { level: 2, name: 'Body' })).toBeTruthy()
    expect(levelOne()).toEqual(['doc.md'])
  })

  const fileRead = () => new Response(JSON.stringify({ path: 'docs/a.md', content: '# Body' }), { status: 200 })

  it('has the path as the only level-1 heading on the file page', async () => {
    serve(fileRead)
    render(<FileView path="docs/a.md" />)

    expect(await screen.findByRole('heading', { level: 2, name: 'Body' })).toBeTruthy()
    expect(levelOne()).toEqual(['docs/a.md'])
  })

  it('keeps the document’s own level in a tab, which draws no title above it', async () => {
    serve(fileRead)
    render(<FileView path="docs/a.md" embedded />)

    expect(await screen.findByRole('heading', { level: 1, name: 'Body' })).toBeTruthy()
  })
})

describe('a decision’s context with a `#` heading', () => {
  it('sits under the page’s title', () => {
    render(<ContextMarkdown text="# Why" />)

    expect(screen.getByRole('heading', { level: 2, name: 'Why' })).toBeTruthy()
    expect(levelOne()).toEqual([])
  })
})
