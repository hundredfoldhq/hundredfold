import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNoticeSink, dismissNotice, holdNotice, raiseNotice } from '@/lib/notices'
import { clearHostBridge, hostNotificationSink } from '@/apps/sdk/host-bridge'
import { Notices } from '../notices'

function appNotice(title: string) {
  hostNotificationSink()!({ title, level: 'info' })
}

beforeEach(() => {
  clearNoticeSink()
  clearHostBridge()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Notices', () => {
  it('shows a dashboard notice with its level and description', () => {
    render(<Notices />)

    act(() => raiseNotice({ title: 'The dialog couldn’t load.', description: 'Reload the page.', level: 'error' }))

    expect(screen.getByRole('alert').textContent).toContain('The dialog couldn’t load.')
    expect(screen.getByRole('alert').textContent).toContain('Reload the page.')
  })

  it('announces a failure as an alert and everything else as a status', () => {
    render(<Notices />)
    act(() => {
      for (const level of ['info', 'success', 'warning'] as const) raiseNotice({ title: level, level })
      hostNotificationSink()!({ title: 'an app failed', level: 'error' })
    })

    expect(screen.getAllByRole('status').map((card) => card.textContent)).toEqual([
      expect.stringContaining('info'), expect.stringContaining('success'), expect.stringContaining('warning'),
    ])
    expect(screen.getByRole('alert').textContent).toContain('an app failed')
  })

  it('leaves one with an action up longer, so there is time to take it back', () => {
    vi.useFakeTimers()
    render(<Notices />)
    act(() => {
      raiseNotice({ title: 'plain' })
      raiseNotice({ title: 'with a way back', action: { label: 'Undo', run: vi.fn() } })
    })

    act(() => { vi.advanceTimersByTime(7_000) })
    expect(screen.queryByText('plain')).toBeNull()
    expect(screen.getByText('with a way back')).not.toBeNull()

    act(() => { vi.advanceTimersByTime(1_500) })
    expect(screen.queryByText('with a way back')).toBeNull()
  })

  it('puts a notice in the place of the last one with its key, with a reading time of its own', () => {
    vi.useFakeTimers()
    render(<Notices />)
    act(() => raiseNotice({ key: 'copy', title: 'Copied one' }))
    act(() => { vi.advanceTimersByTime(5_000) })
    act(() => raiseNotice({ key: 'copy', title: 'Copied two' }))

    expect(screen.queryByText('Copied one')).toBeNull()
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(screen.getByText('Copied two')).not.toBeNull()
  })

  it('takes a notice back by its key, and never an app\'s', () => {
    render(<Notices />)
    act(() => {
      raiseNotice({ key: 'move', title: 'Moved', action: { label: 'Undo', run: vi.fn() } })
      hostNotificationSink()!({ title: 'from an app', level: 'info', key: 'move' } as never)
      dismissNotice('move')
    })

    expect(screen.queryByText('Moved')).toBeNull()
    expect(screen.getByText('from an app')).not.toBeNull()
  })

  it('keeps one that asks for longer until then, and the lines of its description', () => {
    vi.useFakeTimers()
    render(<Notices />)
    act(() => raiseNotice({ title: 'Today', description: '09:00 One\n10:00 Two', dismissAfterMs: 20_000 }))
    act(() => { vi.advanceTimersByTime(19_000) })
    expect(screen.getByText(/09:00 One/).className).toContain('whitespace-pre-line')
    act(() => { vi.advanceTimersByTime(1_500) })
    expect(screen.queryByText('Today')).toBeNull()
  })

  it('offers its one action, which runs and takes the notice away', async () => {
    const run = vi.fn()
    render(<Notices />)
    act(() => raiseNotice({ title: 'Marked done', action: { label: 'Undo', run } }))

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }))

    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Marked done')).toBeNull()
  })

  it('never pushes a dashboard notice with an action off the stack, and caps the rest as before', () => {
    render(<Notices />)
    act(() => {
      for (const name of ['one', 'two', 'three', 'four']) raiseNotice({ title: `done ${name}`, action: { label: 'Undo', run: vi.fn() } })
      for (const name of ['one', 'two', 'three', 'four']) raiseNotice({ title: `plain ${name}` })
      for (const name of ['one', 'two', 'three', 'four']) hostNotificationSink()!({ title: `from app ${name}`, level: 'info', action: { label: 'Keep', run: vi.fn() } } as never)
    })

    expect(screen.getAllByText(/^done /)).toHaveLength(4)
    expect(screen.getAllByText(/^plain /)).toHaveLength(3)
    expect(screen.getAllByText(/^from app /)).toHaveLength(3)
  })

  it('shows only the latest of the notices held for any surface', () => {
    render(<Notices />)

    act(() => {
      raiseNotice({ title: 'another matter' })
      holdNotice({ title: 'first link' }, 10_000)
      holdNotice({ title: 'second link' }, 10_000)
    })

    expect(screen.queryByText('first link')).toBeNull()
    expect(screen.getByText('second link')).not.toBeNull()
    expect(screen.getByText('another matter')).not.toBeNull()
  })

  it('shows dashboard and app notices in the one stack', () => {
    render(<Notices />)

    act(() => {
      raiseNotice({ title: 'from the dashboard', level: 'error' })
      appNotice('from an app')
    })

    const stacks = document.querySelectorAll('[data-notices]')
    expect(stacks).toHaveLength(1)
    expect(stacks[0]!.textContent).toContain('from the dashboard')
    expect(stacks[0]!.textContent).toContain('from an app')
  })

  it('does not let an app flood push a dashboard notice off the screen', () => {
    render(<Notices />)
    act(() => raiseNotice({ title: 'the dashboard is telling you something', level: 'error' }))

    act(() => {
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) appNotice(`app ${n}`)
    })

    expect(screen.getByText('the dashboard is telling you something')).not.toBeNull()
    expect(screen.queryByText('app 5')).toBeNull()
    expect(screen.getByText('app 8')).not.toBeNull()
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(4)
  })

  it('keeps only the newest few dashboard notices, as it does for apps', () => {
    render(<Notices />)

    act(() => {
      for (const n of [1, 2, 3, 4]) raiseNotice({ title: `own ${n}` })
    })

    expect(screen.queryByText('own 1')).toBeNull()
    expect(screen.getByText('own 4')).not.toBeNull()
  })

  it('clears a notice once its reading time is up, and when it is dismissed', async () => {
    vi.useFakeTimers()
    render(<Notices />)
    act(() => raiseNotice({ title: 'transient' }))

    act(() => void vi.advanceTimersByTime(6_000))

    expect(screen.queryByText('transient')).toBeNull()

    vi.useRealTimers()
    act(() => raiseNotice({ title: 'read me' }))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(screen.queryByText('read me')).toBeNull()
  })
})

describe('raiseNotice', () => {
  it('says it in the console when no surface is mounted, instead of dropping it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    raiseNotice({ title: 'nobody is listening', level: 'warning' })

    expect(warn).toHaveBeenCalledWith('[notice] warning: nobody is listening')
  })
})
