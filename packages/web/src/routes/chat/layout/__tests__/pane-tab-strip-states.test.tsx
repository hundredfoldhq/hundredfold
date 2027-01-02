import { describe, expect, it, vi } from 'vitest'
import { cellOf } from './pane-tab-cell'
import { render, screen, within } from '@testing-library/react'
import { PaneTabStrip, type PaneTabItem } from '../pane-tab-strip'
import { todoTabId } from '../core-tab-ids'
import { QUIET_TAB_STATUS, type TabStatus } from '../tab-status'

vi.mock('@/lib/todo-preview', () => ({ useTodoPreview: () => ({ data: { workItem: { title: 'Nightly export times out' } } }) }))

const state = (over: Partial<TabStatus>): TabStatus => ({ ...QUIET_TAB_STATUS, ...over })

function strip(tabs: PaneTabItem[], activeId: string, extra: Partial<Parameters<typeof PaneTabStrip>[0]> = {}) {
  const utils = render(
    <PaneTabStrip groupId="g1" tabs={tabs} activeId={activeId} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} {...extra} />,
  )
  // Matched by value: a view tab's id carries characters a selector would need escaped.
  return { ...utils, tab: (id: string) => [...utils.container.querySelectorAll<HTMLElement>('[data-pane-tab-id]')].find((node) => node.dataset.paneTabId === id)! }
}

describe('a chat tab\'s state, drawn and said (T503)', () => {
  const tabs: PaneTabItem[] = [
    { id: 'run', title: 'Export', employee: 'op', state: state({ activity: 'running' }) },
    { id: 'unread', title: 'Triage', employee: 'op', state: state({ unread: 3 }) },
    { id: 'failed', title: 'Fixture', employee: 'op', state: state({ activity: 'failed' }) },
    { id: 'queued', title: 'Backfill', employee: 'op', state: state({ queued: 2 }) },
  ]

  it('names each state in the tab\'s accessible name, each differently', () => {
    strip(tabs, 'run')
    expect(screen.getByRole('tab', { name: 'Export, running' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Triage, 3 unread' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Fixture, failed' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Backfill, 2 queued' })).toBeTruthy()
  })

  it('draws running as the ring on the lead glyph, unread as a counted badge, failed and queued as marks', () => {
    const { tab } = strip(tabs, 'run')
    expect(tab('run').querySelector('[data-tab-run-ring]')).toBeTruthy()
    expect(tab('unread').querySelector('[data-tab-state="unread"]')?.textContent).toBe('3')
    expect(tab('unread').querySelector('[data-pane-tab-title]')!.className).toContain('font-semibold')
    expect(tab('failed').querySelector('[data-tab-state="failed"]')).toBeTruthy()
    expect(tab('failed').querySelector('[data-pane-tab-title]')!.className).toContain('text-[var(--danger-soft-foreground)]')
    expect(tab('queued').querySelector('[data-tab-state="queued"]')?.textContent).toBe('2')
    for (const id of ['unread', 'failed', 'queued']) expect(tab(id).querySelector('[data-tab-run-ring]')).toBeNull()
  })

  it('gives way to the close button on hover rather than widening the tab', () => {
    const { tab } = strip(tabs, 'run')
    expect(tab('unread').querySelector('[data-tab-state="unread"]')!.className).toContain('hoverable:group-hover/pane-tab:hidden')
  })
})

describe('app tabs (T501, plan D9)', () => {
  const tabs: PaneTabItem[] = [
    { id: 'app:cron', kind: 'app', title: 'Cron' },
    { id: 'app:settings', kind: 'app', title: 'Settings' },
    { id: 'c', title: 'Chat', employee: 'op' },
  ]

  it('draws a page not in front as its glyph, its name shown on hover and kept for assistive tech', () => {
    const { tab } = strip(tabs, 'app:settings')
    const cron = tab('app:cron').querySelector('[data-pane-tab-title]')!
    expect(cron.getAttribute('data-app-collapsed')).toBe('true')
    expect(cron.className).toContain('hoverable:group-hover/pane-tab:max-w-[160px]')
    expect(screen.getByRole('tab', { name: 'Cron' })).toBe(tab('app:cron'))
    expect(tab('app:settings').querySelector('[data-pane-tab-title]')!.getAttribute('data-app-collapsed')).toBeNull()
  })

  it('sets the app tabs apart from the rest with a divider after the last', () => {
    const { tab } = strip(tabs, 'c')
    expect(tab('app:cron').hasAttribute('data-app-last')).toBe(false)
    expect(cellOf(tab('app:settings')).getAttribute('data-app-last')).toBe('true')
  })

  it('draws no divider after an app tab that ends the strip', () => {
    const { tab } = strip([{ id: 'a', title: 'Alpha', employee: 'op', pinned: true, closable: false }, { id: 'app:settings', kind: 'app', title: 'Settings' }], 'app:settings')
    expect(cellOf(tab('app:settings')).hasAttribute('data-app-last')).toBe(false)
  })
})

describe('Todo runs (T502)', () => {
  const head = todoTabId('PLT-214')

  it('draws a Todo\'s tabs as one tinted run headed by its Todo tab, each named as in it', () => {
    const tabs: PaneTabItem[] = [
      { id: head, kind: 'todo', title: 'PLT-214', group: 'PLT-214', groupHead: true },
      { id: 'p1', title: 'Export', employee: 'op', group: 'PLT-214' },
      { id: 'q', title: 'Triage', employee: 'op' },
    ]
    const { container, tab } = strip(tabs, 'q')
    const run = container.querySelector<HTMLElement>('[data-tab-group="PLT-214"]')!
    expect(run.className).toContain('bg-[color-mix(in_oklab,var(--accent)_10%,transparent)]')
    expect(within(run).getAllByRole('tab').map((node) => node.getAttribute('data-pane-tab-id'))).toEqual([head, 'p1'])
    expect(run.contains(tab('q'))).toBe(false)
    expect(cellOf(tab(head)).getAttribute('data-group-head')).toBe('true')
    expect(screen.getByRole('tab', { name: 'Export, in PLT-214' })).toBe(tab('p1'))
    expect(run.querySelector('[data-tab-group-label]')).toBeNull()
  })

  it('labels a run with no Todo tab by the Todo\'s id', () => {
    const tabs: PaneTabItem[] = [
      { id: 'p1', title: 'Export', employee: 'op', group: 'PLT-214' },
      { id: 'p2', title: 'Fixture', employee: 'op', group: 'PLT-214' },
    ]
    const { container } = strip(tabs, 'p1')
    expect(container.querySelector('[data-tab-group="PLT-214"] [data-tab-group-label]')?.textContent).toBe('PLT-214')
  })
})

describe('the rest of the strip (T505, T506)', () => {
  it('marks a pinned tab with the pin, keeping its title, and says it is pinned', () => {
    const { tab } = strip([{ id: 'a', title: 'Alpha', employee: 'op', pinned: true, closable: false }, { id: 'b', title: 'Beta', employee: 'op' }], 'b')
    expect(tab('a').querySelector('[data-tab-pin-mark]')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Alpha, pinned' })).toBe(tab('a'))
  })

  it('draws a preview tab of any kind in italic', () => {
    const view = 'view:url=%2Fapi%2Ffiles%2Fx&name=x.png'
    const { tab } = strip([{ id: 'a', title: 'Alpha', employee: 'op' }, { id: view, kind: 'view', title: 'x.png', preview: true }], 'a')
    expect(tab(view).querySelector('[data-pane-tab-title]')!.className).toContain('italic')
    expect(screen.getByRole('tab', { name: 'x.png, preview' })).toBe(tab(view))
  })

  it('carries the layout menu on the focused strip only', () => {
    const menu = <button type="button">Layout menu</button>
    const tabs: PaneTabItem[] = [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }]
    const { rerender } = strip(tabs, 'a', { focused: true, layoutMenu: menu })
    expect(screen.queryByRole('button', { name: 'Layout menu' })).toBeTruthy()
    rerender(<PaneTabStrip groupId="g1" tabs={tabs} activeId="a" focused={false} layoutMenu={menu} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Layout menu' })).toBeNull()
  })
})
