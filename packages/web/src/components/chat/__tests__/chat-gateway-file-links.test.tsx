import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { FileAttachment } from '../file-attachment'
import { formatMessage } from '../chat-messages'
import { ViewTabOpenContext, type OpenViewTab } from '../file-open-context'
import { FileLinkSessionContext } from '../file-link-session-context'

/* Files and links in a chat open inside the app: the attachment card, and a link in a message to a gateway file. */

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

function setup(ui: React.ReactNode, layout: OpenViewTab | null = null) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  return render(
    <MemoryRouter initialEntries={['/']}>
      <FileLinkSessionContext.Provider value="chat-1">
        <ViewTabOpenContext.Provider value={layout}>{ui}</ViewTabOpenContext.Provider>
      </FileLinkSessionContext.Provider>
      <Where />
    </MemoryRouter>,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('a chat file attachment', () => {
  const card = <FileAttachment name="bundle.zip" size={2048} mimeType="application/zip" url="/api/files/z1" isUser={false} />

  it('opens in the viewer beside the chat from its face, where the layout takes a tab', () => {
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(card, layout)
    const face = screen.getByTestId('file-attachment-open')
    expect(face.getAttribute('href')).toBe('/api/files/z1')
    expect(fireEvent.click(face)).toBe(false)
    expect(layout).toHaveBeenCalledWith({ url: '/api/files/z1', name: 'bundle.zip' }, 'chat-1')
  })

  it('opens the viewer route on a phone, and leaves a modified click to the browser', () => {
    setup(card)
    const face = screen.getByTestId('file-attachment-open')
    expect(fireEvent.click(face, { metaKey: true })).toBe(true)
    expect(screen.getByTestId('where').textContent).toBe('/')
    expect(fireEvent.click(face)).toBe(false)
    expect(screen.getByTestId('where').textContent).toBe('/view?src=%2Fapi%2Ffiles%2Fz1&name=bundle.zip')
  })

  it('keeps a plain download link in a browser tab', () => {
    setup(card)
    const link = screen.getByLabelText('Download bundle.zip')
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('download')).toBe('bundle.zip')
  })

  it('has no face link, and no download, in an installed app for an address that is not a gateway file', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('standalone'), addEventListener() {}, removeEventListener() {} }))
    render(<MemoryRouter><FileAttachment name="x.zip" url="https://example.com/x.zip" isUser={false} /></MemoryRouter>)
    expect(screen.queryByTestId('file-attachment-open')).toBeNull()
    expect(screen.queryByLabelText('Download x.zip')).toBeNull()
  })
})

describe('a link in a chat message', () => {
  it('to a gateway file by its address becomes a link that opens the viewer, root-relative or absolute on the gateway', () => {
    setup(<>{formatMessage('the [mock-up](/api/files/abc) and [report](/api/work-items/TSK-1/attachments/wia_0123456789ab)')}</>)
    const link = screen.getByRole('link', { name: 'mock-up' })
    expect(fireEvent.click(link)).toBe(false)
    expect(screen.getByTestId('where').textContent).toBe('/view?src=%2Fapi%2Ffiles%2Fabc&name=mock-up')
    expect(screen.getByRole('link', { name: 'report' })).toBeTruthy()
  })

  it('to an app page is followed in this window; to the web stays a new tab', () => {
    setup(<>{formatMessage('see [it](https://example.com/a) and [page](/todos/TSK-1)')}</>)
    expect(screen.queryByRole('link', { name: 'page' })).toBeNull()
    const web = screen.getByRole('link', { name: 'it' })
    expect(web.getAttribute('target')).toBe('_blank')
  })

  it('does not link an address that only looks like a file: a traversal, another shape, a query it does not take', () => {
    setup(<>{formatMessage('[a](/api/files/../x) [b](/api/files/x/meta) [c](/api/files/x?path=/etc/passwd) [d](//evil.example/api/files/x)')}</>)
    expect(screen.queryAllByRole('link')).toHaveLength(0)
  })
})
