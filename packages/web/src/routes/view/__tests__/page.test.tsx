import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, Link, RouterProvider, useLocation, type RouteObject } from 'react-router-dom'
import ViewPage from '../page'
import { VIEW_ENTRY_STATE, viewHref } from '@/lib/gateway-file'
import { installGatewayTransport, type GatewayTransport } from '@/lib/gateway-transport'

vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'light' }) }))
vi.mock('@/components/markdown-view', () => ({
  MarkdownView: ({ content }: { content: string }) => <div>{content}</div>,
  SyntaxHighlighter: ({ children }: { children: string }) => <pre>{children}</pre>,
  oneDark: {},
  oneLight: {},
}))

const file = { url: '/api/files/shot-1', name: 'shot.png' }
let restore: (() => void) | null = null

beforeEach(() => {
  const transport: GatewayTransport = {
    profile: { id: 'browser:http://localhost', origin: 'http://localhost' },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error('unused') },
    request: async () => new Response('png', { status: 200, headers: { 'content-type': 'image/png' } }),
    navigate: () => {},
  }
  restore = installGatewayTransport(transport)
})
afterEach(() => { restore?.() })

function Here() {
  const location = useLocation()
  return <span data-testid="here">{location.pathname}</span>
}

function mount(entries: string[], index?: number) {
  const routes: RouteObject[] = [
    { path: '/', element: <><Here /><Link to={viewHref(file)} state={VIEW_ENTRY_STATE}>open</Link></> },
    { path: '/view', element: <ViewPage /> },
    { path: '/todos/:id', element: <><Here /><Link to={viewHref(file)} state={VIEW_ENTRY_STATE}>open</Link></> },
  ]
  const router = createMemoryRouter(routes, { initialEntries: entries, initialIndex: index })
  render(<RouterProvider router={router} />)
  return router
}

describe('the /view route', () => {
  it('shows the file full screen under its name, with a back button', async () => {
    mount([viewHref(file)])
    expect(await screen.findByTestId('gateway-file-image')).toBeTruthy()
    expect(screen.getByTestId('gateway-file-name').textContent).toBe('shot.png')
    expect(screen.getByTestId('gateway-file-back')).toBeTruthy()
  })

  it("says it can't open anything but a gateway file, and fetches nothing", async () => {
    for (const src of ['/etc/passwd', 'https://evil.example/a.png', '/api/files/../x', '//evil.example/api/files/a', '']) {
      const router = createMemoryRouter([{ path: '/view', element: <ViewPage /> }, { path: '/', element: <span data-testid="home" /> }], { initialEntries: [`/view?src=${encodeURIComponent(src)}&name=x`] })
      const view = render(<RouterProvider router={router} />)
      expect((await screen.findByTestId('view-route-invalid')).textContent).toContain("Can't open this file")
      expect(screen.queryByTestId('gateway-file-image')).toBeNull()
      view.unmount()
    }
  })

  it('goes one step back to the page it was opened from when it was pushed from the app', async () => {
    const router = mount(['/todos/TSK-1'])
    fireEvent.click(screen.getByRole('link', { name: 'open' }))
    await screen.findByTestId('gateway-file-back')
    expect(router.state.location.pathname).toBe('/view')
    fireEvent.click(screen.getByTestId('gateway-file-back'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/todos/TSK-1'))
    expect(router.state.historyAction).toBe('POP')
  })

  it('is idempotent: a double tap on back steps back once, not twice', async () => {
    const router = mount(['/', '/todos/TSK-1'], 1)
    fireEvent.click(screen.getByRole('link', { name: 'open' }))
    await screen.findByTestId('gateway-file-back')
    const back = screen.getByTestId('gateway-file-back')
    act(() => { fireEvent.click(back); fireEvent.click(back); fireEvent.click(back) })
    await waitFor(() => expect(router.state.location.pathname).toBe('/todos/TSK-1'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(router.state.location.pathname).toBe('/todos/TSK-1')
  })

  it('steps back once per history entry when a viewer is opened over a viewer (a linked file inside a viewed file)', async () => {
    const second = { url: '/api/files/shot-2', name: 'two.png' }
    const router = createMemoryRouter(
      [{ path: '/', element: <Here /> }, { path: '/view', element: <ViewPage /> }],
      { initialEntries: ['/', { pathname: '/view', search: viewHref(file).slice('/view'.length), state: VIEW_ENTRY_STATE }, { pathname: '/view', search: viewHref(second).slice('/view'.length), state: VIEW_ENTRY_STATE }], initialIndex: 2 },
    )
    render(<RouterProvider router={router} />)
    fireEvent.click(await screen.findByTestId('gateway-file-back'))
    await waitFor(() => expect(router.state.location.search).toContain('shot-1'))
    await screen.findByTestId('gateway-file-back')
    fireEvent.click(screen.getByTestId('gateway-file-back'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  })

  it('has no "Open in a tab" button when the chat route found no tab to put the file in, and the button replaces its own entry', async () => {
    vi.stubGlobal('innerWidth', 1440)
    const router = createMemoryRouter([{ path: '/view', element: <ViewPage /> }, { path: '/', element: <Here /> }], {
      initialEntries: ['/', { pathname: '/view', search: viewHref(file).slice('/view'.length), state: { inAppView: true, noTab: true } }],
      initialIndex: 1,
    })
    render(<RouterProvider router={router} />)
    await screen.findByTestId('gateway-file-back')
    expect(screen.queryByTestId('gateway-file-open-tab')).toBeNull()
    cleanup()
    const again = mount([viewHref(file)])
    fireEvent.click(await screen.findByTestId('gateway-file-open-tab'))
    await waitFor(() => expect(again.state.location.pathname).toBe('/'))
    expect(again.state.historyAction).toBe('REPLACE')
    vi.unstubAllGlobals()
  })

  it('replaces itself with the app home when nothing of the app is behind it (a deep link, a reload in a new tab)', async () => {
    const router = mount([viewHref(file)])
    fireEvent.click(await screen.findByTestId('gateway-file-back'))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it("offers an \"Open in a tab\" hand-off to the chat route on a desktop-width window, and not on a phone", async () => {
    vi.stubGlobal('innerWidth', 1440)
    const desktop = mount([viewHref(file)])
    fireEvent.click(await screen.findByTestId('gateway-file-open-tab'))
    await waitFor(() => expect(desktop.state.location.pathname).toBe('/'))
    expect(desktop.state.location.search).toContain('open=view')
    expect(desktop.state.location.search).toContain('src=%2Fapi%2Ffiles%2Fshot-1')
    vi.stubGlobal('innerWidth', 390)
    cleanup()
    mount([viewHref(file)])
    await screen.findByTestId('gateway-file-back')
    expect(screen.queryByTestId('gateway-file-open-tab')).toBeNull()
    vi.unstubAllGlobals()
  })
})
