import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { act } from '@testing-library/react'
import { api, ApiError } from '@/lib/api'
import { fileTabId } from '../file-tab'
import { viewTabId } from '../view-tab'
import { pinTab } from '../pinned-tabs'
import { createSplitLayout, focusSession, groupOfSession, groupsOf, materializeLayout, openDocTab, placeTab, splitGroup, workingSetFromLayout } from '../split-layout'
import { SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout } from '../split-layout-storage'
import { WORKING_SET_STORAGE_KEY, serializeWorkingSet } from '../../working-set'
import { deletedWhileClosed, offListChats, useSplitWorkingSet, withOffListChats, type ChatLookup } from '../use-split-working-set'

/** A pane holding [a, x] with x shown and focused, stored as the page leaves it. */
function storeTabbedPane() {
  let layout = createSplitLayout(['a'], 'a')
  layout = focusSession(placeTab(layout, groupOfSession(layout, 'a')!.id, 'x'), 'x')
  window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout(layout))
  window.localStorage.setItem(WORKING_SET_STORAGE_KEY, serializeWorkingSet(workingSetFromLayout(layout)))
}

// A desktop window that holds four panes at the 360px minimum (plan D11); jsdom's own 1024px holds two.
const jsdomWindow = { width: window.innerWidth, height: window.innerHeight }
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
})
afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: jsdomWindow.width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: jsdomWindow.height })
})

/** The gateway holds `existing`; any other id is not found, as a deleted session is. */
function gatewayHolds(existing: readonly string[]) {
  return vi.spyOn(api, 'getSession').mockImplementation(async (id: string) => {
    if (existing.includes(id)) return { id }
    throw new ApiError(404, 'Session not found')
  })
}

describe('a chat deleted while the page was closed', () => {
  it('is what the stored layout holds and the session list does not', () => {
    storeTabbedPane()

    expect([...deletedWhileClosed(window.localStorage, new Set(['a']))]).toEqual(['x'])
    expect(deletedWhileClosed(window.localStorage, new Set(['a', 'x'])).size).toBe(0)
  })

  it('is not opened over the survivor of its group when a restored tab puts it in the URL', async () => {
    storeTabbedPane()
    gatewayHolds(['a'])
    // A bare visit: the open-chats list restores x into the URL before the session list arrives.
    const { result, rerender } = renderHook(
      ({ id, sessions }) => useSplitWorkingSet(id, sessions),
      { initialProps: { id: null as string | null, sessions: undefined as Array<{ id: string }> | undefined } },
    )
    rerender({ id: 'x', sessions: undefined })
    rerender({ id: 'x', sessions: [{ id: 'a' }] })
    await waitFor(() => expect(result.current.hydrated).toBe(true))

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a']])
    expect(result.current.state).toMatchObject({ sessionIds: ['a'], focusedId: 'a' })
  })

  it('does not count the chat the page was loaded on, which may just be older than the session list', () => {
    storeTabbedPane()
    const { result } = renderHook(() => useSplitWorkingSet('x', [{ id: 'a' }]))

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a', 'x']])
    expect(result.current.state).toMatchObject({ focusedId: 'x' })
  })

  it('is not opened when the URL names it after the layout has loaded', async () => {
    storeTabbedPane()
    gatewayHolds(['a'])
    const { result, rerender } = renderHook(({ id }) => useSplitWorkingSet(id, [{ id: 'a' }]), { initialProps: { id: null as string | null } })
    await waitFor(() => expect(result.current.hydrated).toBe(true))
    rerender({ id: 'x' })

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a']])
  })

  it('opens again once the URL has moved on, so a deliberate open still works', async () => {
    storeTabbedPane()
    gatewayHolds(['a', 'b'])
    const { result, rerender } = renderHook(({ id }) => useSplitWorkingSet(id, [{ id: 'a' }, { id: 'b' }]), { initialProps: { id: null as string | null } })
    await waitFor(() => expect(result.current.hydrated).toBe(true))
    rerender({ id: 'x' })
    expect(groupsOf(result.current.split.layout).flatMap((group) => group.tabs)).not.toContain('x')
    rerender({ id: 'b' })
    rerender({ id: 'x' })

    expect(groupsOf(result.current.split.layout).flatMap((group) => group.tabs)).toContain('x')
  })
})

describe('a file-only pane', () => {
  const report = fileTabId({ path: 'docs/report.md', sessionId: 'a' })

  /** a | b arranged with the report split out to its own pane, as the page leaves it. */
  function storeFilePane() {
    const arranged = materializeLayout(createSplitLayout(['a', 'b'], 'a'), 2)
    const withFile = openDocTab(arranged, 'a', report)
    const layout = splitGroup(withFile, groupOfSession(withFile, 'a')!.id, 'right', report)
    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout(layout))
    window.localStorage.setItem(WORKING_SET_STORAGE_KEY, serializeWorkingSet(workingSetFromLayout(layout)))
  }

  it('survives a reload, and the working set the URL syncs from holds chats only', () => {
    storeFilePane()
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }, { id: 'b' }]))

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a'], [report], ['b']])
    expect(result.current.state.sessionIds).toEqual(['a', 'b'])
    expect(JSON.parse(window.localStorage.getItem(WORKING_SET_STORAGE_KEY)!).sessionIds).toEqual(['a', 'b'])
  })

  it('keeps focus while the URL names a chat already in the layout, and gives it up when the URL moves', () => {
    storeFilePane()
    const sessions = [{ id: 'a' }, { id: 'b' }]
    const { result, rerender } = renderHook(({ id }) => useSplitWorkingSet(id, sessions), { initialProps: { id: 'a' as string | null } })

    act(() => result.current.split.show(report))
    const fileGroup = groupOfSession(result.current.split.layout, report)!
    expect(result.current.split.layout.focusedGroupId).toBe(fileGroup.id)
    // The route is still a chat: the most recent one stands in for the file pane.
    expect(result.current.state.focusedId).not.toBe(report)

    rerender({ id: 'b' })
    expect(result.current.split.layout.focusedGroupId).toBe(groupOfSession(result.current.split.layout, 'b')!.id)
  })
})

describe('a new chat tab', () => {
  it('opened again while it is already shown and focused, in a pane of its own, counts as opened', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }, { id: 'b' }]))
    let opened = false
    act(() => { opened = result.current.openNewChat(null) })
    expect(opened).toBe(true)
    const fresh = groupsOf(result.current.split.layout).flatMap((group) => group.tabs).find((id) => id.startsWith('new:'))!
    act(() => result.current.drop(fresh, { region: 'right', key: 'a', groupId: groupOfSession(result.current.split.layout, 'a')!.id }, { columns: 1, cap: 4 }))
    act(() => result.current.split.show(fresh))
    expect(groupOfSession(result.current.split.layout, fresh)!.tabs).toEqual([fresh])

    // Nothing changes, but the new chat is on screen: the caller must not fall back to the route composer.
    act(() => { opened = result.current.openNewChat(null) })
    expect(opened).toBe(true)
    expect(groupsOf(result.current.split.layout).flatMap((group) => group.tabs).filter((id) => id.startsWith('new:'))).toEqual([fresh])
  })

  it('is refused with no chat in the layout, so the route composer is the new chat', () => {
    const { result } = renderHook(() => useSplitWorkingSet(null, []))
    let opened = true
    act(() => { opened = result.current.openNewChat(null) })
    expect(opened).toBe(false)
  })
})

describe('a new chat tab that leaves the layout', () => {
  it('takes its draft with it', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }]))
    act(() => { result.current.openNewChat(null) })
    const fresh = groupsOf(result.current.split.layout).flatMap((group) => group.tabs).find((id) => id.startsWith('new:'))!
    const key = Object.keys(window.sessionStorage).find((k) => k.endsWith(fresh))
    expect(key).toBeUndefined()
    const scoped = `hundredfold-chat-draft:${window.location.origin}:${fresh}`
    window.sessionStorage.setItem(scoped, 'abandoned')
    act(() => result.current.split.close(fresh))
    expect(Object.keys(window.sessionStorage).some((k) => k.endsWith(fresh))).toBe(false)
  })
})

describe('a gateway file opened as a tab', () => {
  const picture = { url: '/api/files/shot-1', name: 'tool-image.png' }
  const sessions = [{ id: 'a' }, { id: 'b' }]

  it('opens beside the chat that showed it, once the layout has loaded, and is still there after a reload', () => {
    const first = renderHook(() => useSplitWorkingSet('a', sessions))
    let opened = false
    act(() => { opened = first.result.current.openView('a', picture) })
    expect(opened).toBe(true)
    expect(groupOfSession(first.result.current.split.layout, 'a')!.tabs).toEqual(['a', viewTabId(picture)])
    // The URL's working set names chats only.
    expect(first.result.current.state.sessionIds).not.toContain(viewTabId(picture))
    first.unmount()

    const reloaded = renderHook(() => useSplitWorkingSet('a', sessions))
    expect(groupOfSession(reloaded.result.current.split.layout, viewTabId(picture))).not.toBeNull()
  })

  it('records the Todo it was opened from when a Todo tab is in front, so the strip can group it with the Todo (plan D14)', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', sessions))
    act(() => { result.current.openTodo('a', 'PLT-214') })
    act(() => { result.current.openView(null, picture) })
    expect(result.current.split.layout.tabState[viewTabId(picture)]).toEqual({ openedFrom: 'PLT-214' })
  })

  it('records no Todo for a file opened from a chat, or from a Todo tab that is not in front', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', sessions))
    act(() => { result.current.openView('a', picture) })
    expect(result.current.split.layout.tabState[viewTabId(picture)]).toBeUndefined()
    const other = { url: '/api/files/shot-2', name: 'other.png' }
    act(() => { result.current.openTodo('a', 'PLT-214') })
    act(() => { result.current.split.show('a') })
    act(() => { result.current.openView(null, other) })
    expect(result.current.split.layout.tabState[viewTabId(other)]).toBeUndefined()
  })

  it('keeps the Todo a file was first opened from when it is opened again from another', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', sessions))
    act(() => { result.current.openTodo('a', 'PLT-214') })
    act(() => { result.current.openView(null, picture) })
    act(() => { result.current.openTodo('a', 'SUP-79') })
    act(() => { result.current.openView(null, picture) })
    expect(result.current.split.layout.tabState[viewTabId(picture)]).toEqual({ openedFrom: 'PLT-214' })
  })

  it('is not opened when there is no chat on screen to open it beside: the caller falls back to the viewer page', () => {
    const { result } = renderHook(() => useSplitWorkingSet(null, []))
    let opened = true
    act(() => { opened = result.current.openView(null, picture) })
    expect(opened).toBe(false)
    expect(groupsOf(result.current.split.layout)).toEqual([])
  })
})

describe('the layout menu\'s snap', () => {
  it('splits the focused pane from the layout as shown (the URL\'s chat in front moves right), and keeps it after a reload', () => {
    const sessions = [{ id: 'a' }, { id: 'b' }]
    const first = renderHook(() => useSplitWorkingSet('a', sessions))
    const groupId = groupOfSession(first.result.current.split.layout, 'a')!.id
    act(() => first.result.current.split.place(groupId, 'b', 1))
    act(() => first.result.current.split.snap(groupId, 'split-right', 1))
    const layout = first.result.current.split.layout
    expect(groupsOf(layout).map((group) => group.tabs)).toEqual([['b'], ['a']])
    expect(layout.root).toMatchObject({ type: 'split', direction: 'row' })
    expect(layout.focusedGroupId).toBe(groupOfSession(layout, 'a')!.id)
    first.unmount()
    const reloaded = renderHook(() => useSplitWorkingSet('a', sessions))
    expect(groupsOf(reloaded.result.current.split.layout).map((group) => group.tabs)).toEqual([['b'], ['a']])
  })
})

describe('a stored chat the session list does not carry', () => {
  const page = [{ id: 'a' }]

  it('is looked up, and is the stored layout\'s chat the list lacks', () => {
    storeTabbedPane()
    expect(offListChats(window.localStorage, new Set(['a']))).toEqual(['x'])
    expect(offListChats(window.localStorage, new Set(['a', 'x']))).toEqual([])
  })

  it('stays in its pane on a reload when the gateway still has it', async () => {
    storeTabbedPane()
    const lookup = gatewayHolds(['a', 'x'])
    const { result } = renderHook(() => useSplitWorkingSet('a', page))
    await waitFor(() => expect(result.current.hydrated).toBe(true))

    expect(lookup).toHaveBeenCalledWith('x', expect.anything())
    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a', 'x']])
  })

  it('keeps a pinned one pinned, and in the layout beside a listed chat', async () => {
    let layout = pinTab(placeTab(createSplitLayout(['a'], 'a'), groupOfSession(createSplitLayout(['a'], 'a'), 'a')!.id, 'old'), 'old')
    layout = focusSession(layout, 'a')
    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout(layout))
    window.localStorage.setItem(WORKING_SET_STORAGE_KEY, serializeWorkingSet(workingSetFromLayout(layout)))
    gatewayHolds(['a', 'old'])
    const { result } = renderHook(() => useSplitWorkingSet('a', page))
    await waitFor(() => expect(result.current.hydrated).toBe(true))

    expect(groupsOf(result.current.split.layout).flatMap((group) => group.tabs)).toContain('old')
    expect(result.current.split.layout.pinned).toEqual(['old'])
  })

  it('is dropped when the gateway answers not found', async () => {
    storeTabbedPane()
    gatewayHolds(['a'])
    const { result } = renderHook(() => useSplitWorkingSet('a', page))
    await waitFor(() => expect(result.current.hydrated).toBe(true))

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a']])
  })

  it('is kept when the lookup fails for any other reason, since failing to reach the gateway says nothing about the chat', async () => {
    storeTabbedPane()
    vi.spyOn(api, 'getSession').mockRejectedValue(new ApiError(500, 'boom'))
    const { result } = renderHook(() => useSplitWorkingSet('a', page))
    await waitFor(() => expect(result.current.hydrated).toBe(true))

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a', 'x']])
  })

  it('hydrates once when the list reloads while its lookup is out', async () => {
    storeTabbedPane()
    gatewayHolds(['a', 'x'])
    const { result, rerender } = renderHook(({ sessions }) => useSplitWorkingSet('a', sessions), { initialProps: { sessions: [{ id: 'a' }] } })
    rerender({ sessions: [{ id: 'a' }] })
    await waitFor(() => expect(result.current.hydrated).toBe(true))

    expect(groupsOf(result.current.split.layout).map((group) => group.tabs)).toEqual([['a', 'x']])
  })

  it('hydrates in the same commit when every stored chat is on the list', () => {
    storeTabbedPane()
    const lookup = gatewayHolds([])
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }, { id: 'x' }]))

    expect(lookup).not.toHaveBeenCalled()
    expect(result.current.hydrated).toBe(true)
  })

  it('withOffListChats leaves out only what the lookup calls gone', async () => {
    storeTabbedPane()
    const answers: Record<string, 'exists' | 'gone' | 'unknown'> = { x: 'gone' }
    const lookup: ChatLookup = async (id) => answers[id] ?? 'exists'
    expect([...await withOffListChats(window.localStorage, new Set(['a']), lookup)]).toEqual(['a'])
    answers.x = 'unknown'
    expect([...await withOffListChats(window.localStorage, new Set(['a']), lookup)].sort()).toEqual(['a', 'x'])
  })
})
