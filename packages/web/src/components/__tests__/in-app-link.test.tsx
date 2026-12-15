import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { InAppLink } from '../in-app-link'
import { MarkdownView } from '../markdown-view'
import { ViewTabOpenContext, type OpenViewTab } from '../chat/file-open-context'
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'

vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'light' }) }))

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

function setup(ui: React.ReactNode, layout: OpenViewTab | null = null) {
  return render(
    <MemoryRouter initialEntries={['/todos/TSK-1']}>
      <ViewTabOpenContext.Provider value={layout}>{ui}</ViewTabOpenContext.Provider>
      <Where />
    </MemoryRouter>,
  )
}

const where = () => screen.getByTestId('where').textContent

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

const setNative = () => { (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {} }

describe('a link in rendered text', () => {
  it('opens a gateway file in the app on a plain click, keeping its href for a modified click', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    setup(<InAppLink href="/api/files/abc?inline=1">mock-up.png</InAppLink>)
    const link = screen.getByRole('link', { name: 'mock-up.png' })
    expect(link.getAttribute('href')).toBe('/api/files/abc?inline=1')
    expect(fireEvent.click(link)).toBe(false)
    expect(where()).toBe('/view?src=%2Fapi%2Ffiles%2Fabc&name=mock-up.png')
  })

  it('opens it as a tab where the chat layout takes one', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    const layout = vi.fn<OpenViewTab>(() => true)
    setup(<InAppLink href="/api/work-items/TSK-1/attachments/wia_0123456789ab">spec</InAppLink>, layout)
    fireEvent.click(screen.getByRole('link', { name: 'spec' }))
    expect(layout).toHaveBeenCalledWith({ url: '/api/work-items/TSK-1/attachments/wia_0123456789ab', name: 'spec' }, null)
    expect(where()).toBe('/todos/TSK-1')
  })

  it('leaves a modified click on a gateway file link to the browser', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    setup(<InAppLink href="/api/files/abc">pic</InAppLink>)
    expect(fireEvent.click(screen.getByRole('link', { name: 'pic' }), { ctrlKey: true })).toBe(true)
    expect(where()).toBe('/todos/TSK-1')
  })

  it("follows the app's own pages with the router, in this window, not a browser tab", () => {
    for (const [href, expected] of [['/todos/TSK-2', '/todos/TSK-2'], ['/file?path=docs%2Fa.md', '/file?path=docs%2Fa.md'], ['/chat/abc', '/chat/abc'], ['/?session=s1', '/?session=s1']] as const) {
      const { unmount } = setup(<InAppLink href={href}>go</InAppLink>)
      const link = screen.getByRole('link', { name: 'go' })
      expect(link.getAttribute('target')).toBeNull()
      expect(fireEvent.click(link)).toBe(false)
      expect(where()).toBe(expected)
      unmount()
    }
  })

  it('leaves a modified click on an app page to the browser', () => {
    setup(<InAppLink href="/todos/TSK-2">go</InAppLink>)
    expect(fireEvent.click(screen.getByRole('link', { name: 'go' }), { metaKey: true })).toBe(true)
    expect(where()).toBe('/todos/TSK-1')
  })

  it('keeps an external link external: a new tab, no opener', () => {
    setup(<InAppLink href="https://example.com/a">out</InAppLink>)
    const link = screen.getByRole('link', { name: 'out' })
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(fireEvent.click(link)).toBe(true)
    expect(where()).toBe('/todos/TSK-1')
  })

  it('does not take an unknown path of its own origin, a traversal, or another origin for an app page or a file', () => {
    for (const href of ['/not-a-page/x', '/api/files/../secret', '//evil.example/todos/1', 'https://evil.example/todos/TSK-1', '/api/files/abc/extra', '/api/sessions']) {
      const { unmount } = setup(<InAppLink href={href}>x</InAppLink>)
      expect(screen.getByRole('link', { name: 'x' }).getAttribute('target'), href).toBe('_blank')
      unmount()
    }
  })

  it('treats an absolute link on the active gateway origin as the app', () => {
    const transport: GatewayTransport = {
      profile: { id: 'browser:https://gw.example', origin: 'https://gw.example' },
      httpUrl: (path) => `https://gw.example${path}`, socketUrl: (path) => `wss://gw.example${path}`,
      openSocket: () => { throw new Error('unused') }, request: async () => new Response(null), navigate: () => {},
    }
    const restore = installGatewayTransport(transport)
    try {
      setup(<InAppLink href="https://gw.example/todos/TSK-9">todo</InAppLink>)
      expect(fireEvent.click(screen.getByRole('link', { name: 'todo' }))).toBe(false)
      expect(where()).toBe('/todos/TSK-9')
    } finally {
      restore()
    }
  })
})

describe('markdown (a Todo body, a comment)', () => {
  it('routes its links the same way: a gateway file, an app page, an external address', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    setup(<MarkdownView isDark={false} content={'[shot](/api/files/abc) [other](/todos/TSK-3) [web](https://example.com)'} />)
    const shot = screen.getByRole('link', { name: 'shot' })
    expect(shot.getAttribute('target')).toBe('_blank')
    expect(fireEvent.click(shot)).toBe(false)
    expect(where()).toBe('/view?src=%2Fapi%2Ffiles%2Fabc&name=shot')

    const other = screen.getByRole('link', { name: 'other' })
    expect(other.getAttribute('target')).toBeNull()

    expect(screen.getByRole('link', { name: 'web' }).getAttribute('target')).toBe('_blank')
  })
})

describe('in the native app shell', () => {
  // The shell opens a navigation to another origin in the system browser. A `_blank` link on macOS opened nothing
  // from a real click (see `externalLinkTarget`), so the shell's external links name no target.
  it('names no target on an external link, so a plain click navigates away and the shell hands it to the system browser', () => {
    setNative()
    setup(<InAppLink href="https://github.com/hundredfoldhq/hundredfold/pull/664">pr</InAppLink>)
    const link = screen.getByRole('link', { name: 'pr' })
    expect(link.getAttribute('target')).toBeNull()
    expect(link.getAttribute('href')).toBe('https://github.com/hundredfoldhq/hundredfold/pull/664')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(where()).toBe('/todos/TSK-1')
  })

  it('does the same for an external link in markdown, and leaves an app page and a gateway file as they are', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    setNative()
    setup(<MarkdownView isDark={false} content={'[shot](/api/files/abc) [other](/todos/TSK-3) [web](https://example.com)'} />)
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('target')).toBeNull()

    const other = screen.getByRole('link', { name: 'other' })
    expect(other.getAttribute('target')).toBeNull()
    expect(fireEvent.click(other)).toBe(false)
    expect(where()).toBe('/todos/TSK-3')

    const shot = screen.getByRole('link', { name: 'shot' })
    expect(shot.getAttribute('target')).toBe('_blank')
    expect(fireEvent.click(shot)).toBe(false)
    expect(where()).toBe('/view?src=%2Fapi%2Ffiles%2Fabc&name=shot')
  })
})
