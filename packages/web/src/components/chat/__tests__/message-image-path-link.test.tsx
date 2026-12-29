import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { formatMessage } from '../chat-messages'
import { inFileLinkSession } from '../file-link-session-context'
import { FileOpenContext, type OpenFile } from '../file-open-context'

// Every path opens here: whether one does is file-link-reachability.test.tsx's to say.
vi.mock('@/lib/file-reachability', () => ({ useFileReachable: (path: string | null) => path !== null }))

function renderMessage(text: string, openFile: OpenFile | null = vi.fn<OpenFile>(() => true)) {
  return render(
    <FileOpenContext.Provider value={openFile}>{inFileLinkSession('chat-1', formatMessage(text))}</FileOpenContext.Provider>,
  )
}

describe('a picture an agent names in markdown image syntax', () => {
  it('is a link that opens the file in the app, read where the session runs, with no stray "!"', () => {
    const openFile = vi.fn<OpenFile>(() => true)
    const { container } = renderMessage('Here it is: ![the page](/tmp/shots/page.png) done', openFile)
    const link = screen.getByRole('link', { name: '/tmp/shots/page.png' })
    expect(link.getAttribute('href')).toBe('/file?path=%2Ftmp%2Fshots%2Fpage.png&session=chat-1')
    expect(fireEvent.click(link)).toBe(false)
    expect(openFile).toHaveBeenCalledWith('/tmp/shots/page.png', 'chat-1')
    expect(container.textContent).toBe('Here it is: /tmp/shots/page.png done')
  })

  it('links a plain [text](path) to a picture too', () => {
    renderMessage('see [the shot](/tmp/a/b.jpeg)')
    expect(screen.getByRole('link', { name: '/tmp/a/b.jpeg' })).toBeTruthy()
  })

  it('leaves every other markdown link as it was: web links stay links, a path to a document stays text', () => {
    const { container } = renderMessage('[site](https://example.com/a.png) and [notes](/tmp/a/notes.md) and ![x](javascript:alert(1))')
    const links = screen.getAllByRole('link') as HTMLAnchorElement[]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/a.png'])
    expect(container.textContent).toContain('notes')
    expect(container.querySelector('a[href^="javascript"]')).toBeNull()
  })
})
