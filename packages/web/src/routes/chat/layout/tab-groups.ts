import { isTodoId } from '@/lib/todo-id'
import { isAppTabId } from '@/components/shell/tabs/registry'
import { parseTodoBoardTabId, parseTodoTabId, todoTabId } from './core-tab-ids'
import { isViewTabId } from './view-tab'
import { isChatTabId } from './tab-kind'
import { focusedGroup, groupOfSession, type SplitLayout } from './split-layout'
import { withTabState } from './route-tab'

/**
 * Todo groups (plan D14): the tabs of one strip that belong to one Todo, drawn together as a tinted run.
 * Membership is computed each time the strip is drawn, never stored: a tab belongs to Todo T when it is
 * T's Todo tab or sub-board tab, a chat whose session is linked to T, or a `view:` tab whose tab state says
 * it was opened from T (`openedFrom`, written when it opened: use-split-working-set.ts openView). The
 * layout keeps its own tab order; the strip draws `displayOrder` of it and maps a drop back with
 * `storedSlot`, so a member dragged out of its run comes back to it, and the run moves with its first member.
 */

export interface TabGroupInputs {
  /** The Todo a chat's session is linked to (its session record's `workItemId`), or null. */
  sessionTodo(sessionId: string): string | null
  /** Every tab's inner state, by id (layout v2 `tabState`). */
  tabState: Readonly<Record<string, unknown>>
}

/** What a view tab's state carries when it was opened from a Todo. */
export interface OpenedFromState {
  openedFrom: string
}

/** The Todo a view tab was opened from, from its tab state; null when it names none. */
export function openedFromOf(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null
  const openedFrom = (state as Partial<OpenedFromState>).openedFrom
  return typeof openedFrom === 'string' && isTodoId(openedFrom) ? openedFrom : null
}

/**
 * The layout once `viewId` opened (`after`), recording the Todo it was opened from: the Todo whose tab was in
 * front of the focused pane (`before`), when the opener named no chat. A view already open keeps what it had.
 */
export function withOpenedFrom(before: SplitLayout, after: SplitLayout, viewId: string, ownerSessionId: string | null): SplitLayout {
  if (ownerSessionId || groupOfSession(before, viewId) || !groupOfSession(after, viewId)) return after
  const front = focusedGroup(before)?.activeTab
  const todoId = front ? parseTodoTabId(front) : null
  if (!todoId || !isTodoId(todoId)) return after
  const state = after.tabState[viewId]
  return withTabState(after, viewId, { ...(state && typeof state === 'object' ? state : {}), openedFrom: todoId } satisfies OpenedFromState)
}

/** The Todo a tab belongs to, or null. */
export function todoOfTab(tabId: string, inputs: TabGroupInputs): string | null {
  const todoId = parseTodoTabId(tabId) ?? parseTodoBoardTabId(tabId)
  if (todoId) return isTodoId(todoId) ? todoId : null
  if (isViewTabId(tabId)) return openedFromOf(inputs.tabState[tabId])
  if (!isChatTabId(tabId)) return null
  const linked = inputs.sessionTodo(tabId)
  return linked && isTodoId(linked) ? linked : null
}

export type StripEntry =
  | { type: 'tab'; id: string }
  /** `head` is the Todo's own tab when it is in the run; `members` are the rest, in their stored order. */
  | { type: 'group'; todoId: string; head: string | null; members: string[] }

/**
 * A strip's tabs as the strip draws them. App tabs come first and pinned tabs next (as the layout already
 * orders them: pinned-order.ts), and neither joins a group. Of the rest, every Todo with two or more tabs
 * here becomes one run, at the place of its first tab, headed by the Todo tab when that is one of them. A
 * Todo with a single tab here makes no group: that tab is drawn as any other.
 */
export function groupStripTabs(tabs: readonly string[], pinned: readonly string[], todoOf: (tabId: string) => string | null): StripEntry[] {
  const apps = tabs.filter(isAppTabId)
  const pinnedTabs = tabs.filter((id) => !isAppTabId(id) && pinned.includes(id))
  const rest = tabs.filter((id) => !isAppTabId(id) && !pinned.includes(id))
  const todoById = new Map(rest.map((id) => [id, todoOf(id)]))
  const runOf = (id: string) => {
    const todoId = todoById.get(id) ?? null
    return todoId && rest.filter((other) => todoById.get(other) === todoId).length >= 2 ? todoId : null
  }
  const entries: StripEntry[] = [...apps, ...pinnedTabs].map((id) => ({ type: 'tab', id }))
  const placed = new Set<string>()
  for (const id of rest) {
    const todoId = runOf(id)
    if (!todoId) entries.push({ type: 'tab', id })
    else if (!placed.has(todoId)) {
      placed.add(todoId)
      entries.push(runEntry(todoId, rest.filter((other) => todoById.get(other) === todoId)))
    }
  }
  return entries
}

/** A Todo's run: its own tab at the head when it is one of them, the rest in their stored order. */
function runEntry(todoId: string, run: readonly string[]): StripEntry {
  const head = run.includes(todoTabId(todoId)) ? todoTabId(todoId) : null
  return { type: 'group', todoId, head, members: run.filter((other) => other !== head) }
}

/** The tab ids in the order the strip draws them. */
export function displayOrder(entries: readonly StripEntry[]): string[] {
  return entries.flatMap((entry) => (entry.type === 'tab' ? [entry.id] : [...(entry.head ? [entry.head] : []), ...entry.members]))
}

/**
 * Where a tab dropped at `displayIndex` of the drawn strip goes in the stored tab list: in front of the tab
 * it was dropped before, or at the end. A run is one block to a tab not in it: dropped anywhere in front of
 * or inside a run, it goes in front of the run's first stored tab, since a run stands where that tab does.
 * `displayIndex` counts the drawn strip without the tab itself (a tab of this strip being moved), as the
 * strip's own reorder index does, and the result counts the stored list the same way, as placeTab takes it.
 */
export function storedSlot(display: readonly string[], stored: readonly string[], tabId: string, displayIndex: number, groupOf: (tabId: string) => string | null = () => null): number {
  const drawn = display.filter((id) => id !== tabId)
  const kept = stored.filter((id) => id !== tabId)
  const before = drawn[displayIndex]
  if (before === undefined) return kept.length
  const run = groupOf(before)
  const block = run && run !== groupOf(tabId) ? kept.filter((id) => groupOf(id) === run) : [before]
  const index = Math.min(...block.map((id) => kept.indexOf(id)).filter((at) => at >= 0))
  return Number.isFinite(index) ? index : kept.length
}

/** Which run each drawn tab is in, by tab id. */
export function runsOf(entries: readonly StripEntry[]): (tabId: string) => string | null {
  const run = new Map(entries.flatMap((entry) => (entry.type === 'group' ? [...(entry.head ? [entry.head] : []), ...entry.members].map((id) => [id, entry.todoId] as const) : [])))
  return (tabId) => run.get(tabId) ?? null
}
