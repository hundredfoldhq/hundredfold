import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useLocation, type RouteObject } from 'react-router-dom'
import type { ReactNode } from 'react'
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

  it('opens the tab once the layout is ready, then leaves the address without any of it, by a replace', async () => {
    const open = vi.fn(() => true)
    const router = mount(`${viewTabHref(file)}&session=s1`, <Intent open={open} ready />)
    await waitFor(() => expect(where()).toBe('/?session=s1'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(file)
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('waits for the layout and leaves the link in the address until it has opened the tab', async () => {
    const open = vi.fn(() => true)
    const router = mount(viewTabHref(file), <Intent open={open} ready={false} />)
    await settle()
    expect(open).not.toHaveBeenCalled()
    expect(router.state.location.search).toContain('open=view')
  })

  it('lands on the full-screen viewer, in place of the address, when the layout cannot take the file (a phone, no chat)', async () => {
    const open = vi.fn(() => false)
    const router = mount(viewTabHref(file), <Intent open={open} ready />)
    await waitFor(() => expect(where()).toBe('/view?src=%2Fapi%2Ffiles%2Fshot-1&name=shot.png'))
    expect(router.state.historyAction).toBe('REPLACE')
    expect(router.state.location.state).toEqual({ inAppView: true })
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
