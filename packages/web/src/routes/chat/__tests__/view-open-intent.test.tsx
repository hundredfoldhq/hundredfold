import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { useNavigate } from 'react-router-dom'
import { createMemoryRouter, RouterProvider, useLocation, type RouteObject } from 'react-router-dom'
import { useEffect, useState, type ReactNode } from 'react'
import { useViewOpenIntent } from '../use-layout-tab-openers'
import { viewTabHref } from '@/lib/todos-tab-entry'

/* The `?open=view&src=&name=` link, on a data router: the viewer page's "Open in a tab" and the Todo page's hand-off.
 * Consumed once, replace-navigated, never left in the address; a file the layout cannot take is never dropped. */

const file = { url: '/api/files/shot-1', name: 'shot.png' }

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

function mount(entry: string, ui: ReactNode) {
  const routes: RouteObject[] = [{ path: '*', element: <>{ui}<Where /></> }]
  const router = createMemoryRouter(routes, { initialEntries: [entry] })
  render(<RouterProvider router={router} />)
  return router
}

function Intent({ open, ready, failed }: { open: (f: typeof file) => boolean; ready: boolean; failed?: boolean }) {
  useViewOpenIntent(open, ready, failed)
  return null
}

const where = () => screen.getByTestId('where').textContent
const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

describe('the view tab link', () => {
  it('is the chat route carrying the file, and nothing a script could use', () => {
    expect(viewTabHref(file)).toBe('/?open=view&src=%2Fapi%2Ffiles%2Fshot-1&name=shot.png')
  })

  it('opens the tab once the layout is ready and leaves the address without any of it, by a replace', async () => {
    const open = vi.fn(() => true)
    const router = mount(`${viewTabHref(file)}&session=s1`, <Intent open={open} ready />)
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1))
    expect(open).toHaveBeenCalledWith(file)
    await waitFor(() => expect(where()).toBe('/?session=s1'))
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('holds the file until the layout is ready, then opens it once and drops the link from the address', async () => {
    const open = vi.fn(() => true)
    let setReady: (ready: boolean) => void = () => {}
    function Late() {
      const [ready, set] = useState(false)
      setReady = set
      return <Intent open={open} ready={ready} />
    }
    mount(viewTabHref(file), <Late />)
    await settle()
    expect(open).not.toHaveBeenCalled()
    expect(where()).toContain('open=view')
    act(() => setReady(true))
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(where()).toBe('/'))
    await settle()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it("survives the route's own redirect off the bare address (a bare / settling on its chat), which drops everything it does not carry", async () => {
    const open = vi.fn(() => true)
    function Redirect() {
      const navigate = useNavigate()
      useEffect(() => { void navigate('/?session=s1', { replace: true }) }, [navigate])
      return null
    }
    let setReady: (ready: boolean) => void = () => {}
    function Late() {
      const [ready, set] = useState(false)
      setReady = set
      return <><Redirect /><Intent open={open} ready={ready} /></>
    }
    mount(viewTabHref(file), <Late />)
    await waitFor(() => expect(where()).toBe('/?session=s1'))
    expect(open).not.toHaveBeenCalled()
    act(() => setReady(true))
    await waitFor(() => expect(open).toHaveBeenCalledWith(file))
  })

  it('lands on the full-screen viewer, in place of the address, when the layout cannot take the file (a phone, no chat), marked as having no tab to offer', async () => {
    window.history.replaceState({ idx: 1 }, '')
    const open = vi.fn(() => false)
    const router = mount(viewTabHref(file), <Intent open={open} ready />)
    await waitFor(() => expect(where()).toBe('/view?src=%2Fapi%2Ffiles%2Fshot-1&name=shot.png'))
    expect(router.state.historyAction).toBe('REPLACE')
    expect(router.state.location.state).toEqual({ inAppView: true, noTab: true })
    window.history.replaceState(null, '')
  })

  it('does not mark the viewer as entered from the app when the link was opened in a fresh browser tab, so back cannot leave the app', async () => {
    window.history.replaceState({ idx: 0 }, '')
    const open = vi.fn(() => false)
    const router = mount(viewTabHref(file), <Intent open={open} ready />)
    await waitFor(() => expect(where()).toContain('/view?src='))
    expect(router.state.location.state).toEqual({ noTab: true })
    window.history.replaceState(null, '')
  })

  it('lands on the viewer too when the session list failed and the layout can never be ready', async () => {
    const open = vi.fn(() => true)
    mount(viewTabHref(file), <Intent open={open} ready={false} failed />)
    await waitFor(() => expect(where()).toContain('/view?src='))
    expect(open).not.toHaveBeenCalled()
  })

  it('drops a link naming no file the viewer accepts from the address, opening nothing', async () => {
    const open = vi.fn(() => true)
    const router = mount('/?session=s1&open=view&src=https%3A%2F%2Fevil.example%2Fa.png&name=x', <Intent open={open} ready />)
    await waitFor(() => expect(where()).toBe('/?session=s1'))
    await settle()
    expect(open).not.toHaveBeenCalled()
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('does nothing for an address without it', async () => {
    const open = vi.fn(() => true)
    mount('/?session=s1', <Intent open={open} ready />)
    await settle()
    expect(open).not.toHaveBeenCalled()
    expect(where()).toBe('/?session=s1')
  })
})
