import { useReducer } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { PaneTabsProvider } from '../pane-tabs-provider'
import { usePaneTabsDocPane } from '@/components/chat/pane-tabs-context'
import { CHAT_SESSION_DND_MIME, clearChatSessionDrag } from '../../chat-session-dnd'
import { PANE_TAB_DND_MIME, clearPaneTabDrag, hasPaneTabDrag, tabOnlyDragId, writePaneTabDrag } from '../pane-tab-dnd'
import {
  createSplitLayout,
  groupOfSession,
  groupsOf,
  materializeLayout,
  openDocTab,
  openStandaloneTab,
  paneKeyOf,
  placeTab,
  type SplitLayout,
} from '../split-layout'
import { restoreSplitLayout, serializeSplitLayout } from '../split-layout-storage'
import { applySplitDrop } from '../split-drop'
import { CALENDAR_TAB_ID, TODOS_TAB_ID, todoBoardTabId } from '../tab-kind'
import { cellOf } from './pane-tab-cell'
import type { SplitLayoutControls } from '../use-split-working-set'

/**
 * Page tabs (an app page such as Limits, the Todos board, the calendar, a Todo's sub-board) drag with the same wiring
 * as a chat tab: the strip's tab is the handle, an edge splits it out, the middle moves it into a pane's strip, and the
 * layout that results is what a reload restores.
 */

vi.mock('@/components/chat/doc-view', () => ({
  DocView: ({ doc }: { doc: { kind: string } }) => <div data-testid="page-view">{doc.kind}</div>,
}))
vi.mock('@/lib/todo-preview', () => ({ useTodoPreview: () => ({ data: { workItem: { title: 'A Todo' } } }) }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock('@/hooks/use-sessions', () => ({
  useRenamedTitles: () => ({}),
  useUpdateSession: () => ({ mutateAsync: vi.fn().mockResolvedValue(undefined) }),
  useSessions: () => ({ data: [{ id: 'a', title: 'Alpha', employee: 'op', status: 'idle' }, { id: 'b', title: 'Beta', employee: 'op', status: 'idle' }] }),
}))

const LIMITS = 'app:limits'
const CRON = 'app:cron'
const SKILLS = 'app:skills'
const PAGE_TABS = [LIMITS, CRON, 'app:settings', TODOS_TAB_ID, CALENDAR_TAB_ID, todoBoardTabId('ACM-7')]
const context = { columns: 2, cap: 6 }

const tabsOf = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)
const groupId = (layout: SplitLayout, tabId: string) => groupOfSession(layout, tabId)!.id

/** a and b side by side, arranged, with `page` open in a's pane (as the rail opens it). */
const chatsWithPage = (page: string) => openDocTab(materializeLayout(createSplitLayout(['a', 'b'], 'b'), 2), 'a', page)

function fakeDataTransfer() {
  const store: Record<string, string> = {}
  return {
    get types() { return Object.keys(store) },
    setData: (type: string, value: string) => { store[type] = value },
    getData: (type: string) => store[type] ?? '',
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
  }
}

afterEach(() => { clearPaneTabDrag(); clearChatSessionDrag() })

describe.each(PAGE_TABS)('the drag of the page tab %s', (page) => {
  it('is a tab drag only: no chat-session payload, and the pane drop surface takes it by its id', () => {
    const dataTransfer = fakeDataTransfer()
    writePaneTabDrag(dataTransfer as unknown as DataTransfer, { groupId: 'g1', tabId: page })
    expect(dataTransfer.types).toEqual([PANE_TAB_DND_MIME])
    expect(dataTransfer.types).not.toContain(CHAT_SESSION_DND_MIME)
    expect(hasPaneTabDrag(dataTransfer as unknown as DataTransfer)).toBe(true)
    expect(tabOnlyDragId(dataTransfer as unknown as DataTransfer)).toBe(page)
  })

  it('splits it out on every edge of another pane, leaving that pane its chat', () => {
    const layout = chatsWithPage(page)
    const target = groupOfSession(layout, 'b')!
    for (const region of ['left', 'right', 'top', 'bottom'] as const) {
      const next = applySplitDrop(layout, page, { region, key: 'b', groupId: target.id }, context)
      expect(groupOfSession(next, page)!.tabs).toEqual([page])
      expect(groupOfSession(next, 'a')!.tabs).toEqual(['a'])
      expect(next.focusedGroupId).toBe(groupId(next, page))
    }
  })

  it('moves it into another pane on a centre drop, and out to a pane of its own at the empty end', () => {
    const layout = chatsWithPage(page)
    const inside = applySplitDrop(layout, page, { region: 'center', key: 'b', groupId: groupId(layout, 'b') }, context)
    expect(groupOfSession(inside, page)!.tabs).toContain('b')
    expect(groupOfSession(inside, 'a')!.tabs).toEqual(['a'])
    const out = applySplitDrop(layout, page, { region: 'end', key: null, groupId: null }, context)
    expect(groupOfSession(out, page)!.tabs).toEqual([page])
    expect(groupsOf(out)).toHaveLength(3)
  })

  it('survives a reload as the pane it was dropped in', () => {
    const layout = chatsWithPage(page)
    const split = applySplitDrop(layout, page, { region: 'right', key: 'b', groupId: groupId(layout, 'b') }, context)
    const restored = restoreSplitLayout(serializeSplitLayout(split))
    expect(tabsOf(restored)).toEqual(tabsOf(split))
    expect(restored.focusedGroupId).toBe(split.focusedGroupId)
  })
})

describe('a pane that holds only a page', () => {
  /** A harness for the provider: real layout ops on a layout held in a variable, re-rendered on change. */
  function harness(start: SplitLayout) {
    let layout = start
    let rerender: () => void = () => undefined
    const set = (next: SplitLayout) => { layout = next; act(() => rerender()) }
    const controls = (): SplitLayoutControls => ({
      layout,
      resize: vi.fn(),
      equalize: vi.fn(),
      place: (group: string, id: string, index?: number) => set(placeTab(layout, group, id, index)),
      close: vi.fn(),
      closeAll: vi.fn(),
      keep: vi.fn(),
      pin: vi.fn(),
      unpin: vi.fn(),
      show: vi.fn(),
      focusPane: vi.fn(),
      snap: vi.fn(),
      closeOthers: vi.fn(),
      splitRight: vi.fn(),
    } as unknown as SplitLayoutControls)
    return { controls, get layout() { return layout }, bind: (fn: () => void) => { rerender = fn } }
  }

  function PagePane({ paneKey }: { paneKey: string }) {
    return <div>{usePaneTabsDocPane()(paneKey)}</div>
  }

  function Mount({ h, paneKey }: { h: ReturnType<typeof harness>; paneKey: string }) {
    const [, force] = useReducer((n: number) => n + 1, 0)
    h.bind(force)
    return (
      <PaneTabsProvider split={h.controls()} onSelect={vi.fn()}>
        <PagePane paneKey={paneKey} />
      </PaneTabsProvider>
    )
  }

  /** a | b arranged with the page in a pane of its own at the end. */
  const pageOnly = (page: string) => openStandaloneTab(materializeLayout(createSplitLayout(['a', 'b'], 'a'), 2), page)

  it.each(PAGE_TABS)('draws %s under a strip whose lone tab is the drag handle', (page) => {
    const h = harness(pageOnly(page))
    render(<Mount h={h} paneKey={page} />)
    const strip = screen.getByTestId('pane-tab-strip')
    expect(strip.querySelectorAll('[role="tab"]')).toHaveLength(1)
    const cell = cellOf(screen.getByRole('tab'))
    expect(cell.getAttribute('draggable')).toBe('true')

    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(cell, { dataTransfer })
    expect(JSON.parse(dataTransfer.getData(PANE_TAB_DND_MIME))).toEqual({ groupId: groupId(h.layout, page), tabId: page })
    expect(tabOnlyDragId(dataTransfer as unknown as DataTransfer)).toBe(page)
  })

  it('re-orders its page tabs by dragging one past another within the strip', () => {
    const base = pageOnly(LIMITS)
    const group = groupId(base, LIMITS)
    const h = harness(placeTab(placeTab(openDocTab(openDocTab(base, 'a', CRON), 'a', SKILLS), group, CRON), group, SKILLS))
    expect(tabsOf(h.layout).find((tabs) => tabs.includes(LIMITS))).toEqual([LIMITS, CRON, SKILLS])
    const pane = groupOfSession(h.layout, LIMITS)!
    render(<Mount h={h} paneKey={paneKeyOf(pane, h.layout.focusHistory)} />)
    const strip = screen.getByTestId('pane-tab-strip')
    // jsdom has no layout: give each tab's pill a 100px slot so the pointer maps to a slot.
    ;[LIMITS, CRON, SKILLS].forEach((id, i) => {
      const cell = strip.querySelector<HTMLElement>(`[data-pane-tab-cell="${id}"]`)!
      cell.getBoundingClientRect = () => ({ left: i * 100, width: 100, right: i * 100 + 100, top: 0, bottom: 30, height: 30, x: i * 100, y: 0, toJSON: () => ({}) })
    })

    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(strip.querySelector(`[data-pane-tab-cell="${LIMITS}"]`)!, { dataTransfer })
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(drop, { dataTransfer, clientX: 260 })
    act(() => { strip.dispatchEvent(drop) })

    expect(tabsOf(h.layout).find((tabs) => tabs.includes(LIMITS))).toEqual([CRON, SKILLS, LIMITS])
  })
})
