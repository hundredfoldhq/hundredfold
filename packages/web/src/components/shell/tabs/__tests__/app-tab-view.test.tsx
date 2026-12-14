import { act, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useNavigate, useNavigationType, useParams } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { TabHostContext, TabStateContext } from '../tab-state'

/** A page that says how it was reached, and that moves to a job the way a page settles its own address. */
function CronProbe() {
  const navigate = useNavigate()
  const { jobId } = useParams()
  return (
    <div>
      <span data-testid="navigation-type">{useNavigationType()}</span>
      <span data-testid="job">{jobId ?? 'none'}</span>
      <button type="button" onClick={() => navigate('/cron/job-1', { replace: true })}>settle</button>
      <button type="button" onClick={() => navigate('/cron/job-2')}>open job 2</button>
      <button type="button" onClick={() => navigate('/hooks')}>leave</button>
    </div>
  )
}
vi.mock('@/routes/cron/page', () => ({ default: CronProbe }))
vi.mock('@/routes/cron/detail', () => ({ default: CronProbe }))
vi.mock('@/contrib/use-contributions', () => ({ useContributions: () => [] }))

const { default: AppTabView } = await import('../app-tab-view')
await import('@/routes/cron/page')

function mount({ focusedTabId, windowEntry }: { focusedTabId: string; windowEntry: 'push' | 'load' }) {
  const setTabState = vi.fn()
  const element = (
    <TabHostContext.Provider value={{ focusedTabId, setTabState }}>
      <TabStateContext.Provider value={{}}>
        <AppTabView tabId="app:cron" />
      </TabStateContext.Provider>
    </TabHostContext.Provider>
  )
  const router = createMemoryRouter([{ path: '*', element }], { initialEntries: ['/'] })
  if (windowEntry === 'push') void router.navigate('/hooks')
  render(<RouterProvider router={router} />)
  return { router, setTabState }
}

describe('a page drawn as a tab', () => {
  it('sees the window\'s own navigation while it is the tab in front: a rail click is a push, not a Back', async () => {
    mount({ focusedTabId: 'app:cron', windowEntry: 'push' })
    expect((await screen.findByTestId('navigation-type')).textContent).toBe('PUSH')
  })

  it('sees a restore while it sits behind another tab', async () => {
    mount({ focusedTabId: 'other', windowEntry: 'push' })
    expect((await screen.findByTestId('navigation-type')).textContent).toBe('POP')
  })

  it('settles its own address into its tab, not the window, while it sits behind another tab', async () => {
    const { router, setTabState } = mount({ focusedTabId: 'other', windowEntry: 'load' })
    await screen.findByTestId('job')
    act(() => screen.getByRole('button', { name: 'settle' }).click())
    await waitFor(() => expect(setTabState).toHaveBeenCalledWith('app:cron', { jobId: 'job-1' }))
    expect(router.state.location.pathname).toBe('/')
  })

  it('moves the window when it is the tab in front', async () => {
    const { router, setTabState } = mount({ focusedTabId: 'app:cron', windowEntry: 'load' })
    await screen.findByTestId('job')
    act(() => screen.getByRole('button', { name: 'settle' }).click())
    await waitFor(() => expect(router.state.location.pathname).toBe('/cron/job-1'))
    expect(setTabState).not.toHaveBeenCalled()
  })

  // The operator's click in a pane behind: the pane comes in front on the same click (its frame focuses on the
  // click as it bubbles), and the window then follows the tab in front. The tab must already hold where the click
  // went, or that follow takes the window back to where the tab was and the click is lost.
  it('takes a click in a pane behind into its tab as well as the window, so focusing the pane does not undo it', async () => {
    const { router, setTabState } = mount({ focusedTabId: 'other', windowEntry: 'load' })
    await screen.findByTestId('job')
    act(() => screen.getByRole('button', { name: 'open job 2' }).click())
    expect(setTabState).toHaveBeenCalledWith('app:cron', { jobId: 'job-2' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/cron/job-2'))
    expect(router.state.historyAction).toBe('PUSH')
  })

  it('leaves its tab alone when a click in it goes to another page', async () => {
    const { router, setTabState } = mount({ focusedTabId: 'other', windowEntry: 'load' })
    await screen.findByTestId('job')
    act(() => screen.getByRole('button', { name: 'leave' }).click())
    await waitFor(() => expect(router.state.location.pathname).toBe('/hooks'))
    expect(setTabState).not.toHaveBeenCalled()
  })

  it('does not touch its tab for a push while it is in front: the address carries it', async () => {
    const { router, setTabState } = mount({ focusedTabId: 'app:cron', windowEntry: 'load' })
    await screen.findByTestId('job')
    act(() => screen.getByRole('button', { name: 'open job 2' }).click())
    await waitFor(() => expect(router.state.location.pathname).toBe('/cron/job-2'))
    expect(setTabState).not.toHaveBeenCalled()
  })
})
