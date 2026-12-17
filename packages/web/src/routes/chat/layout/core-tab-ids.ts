import { isTodoId } from '@/lib/todo-id'

/** The ids of the tab kinds the layout core needs and the registry builds on (components/shell/tabs/registry.ts).
 * Kept apart from tab-kind.ts, which delegates to the registry, so neither imports the other. */

const TODO_TAB_PREFIX = 'todo:'
const TODO_BOARD_TAB_PREFIX = 'todo-board:'
const NEW_CHAT_TAB_PREFIX = 'new:'

/** The Todos board's tab. There is only ever one, so its id is fixed: opening it again shows it. */
export const TODOS_TAB_ID = 'todos:'

/** What the Todos board's tab is called, in a pane's tab strip. */
export const TODOS_TAB_TITLE = 'Todos'

/** The calendar's tab: one at most, like the Todos board's. */
export const CALENDAR_TAB_ID = 'calendar:'

export const CALENDAR_TAB_TITLE = 'Calendar'

/**
 * What the rail's Chats item and a sidebar's New chat button drag. A new chat's tab id carries a serial only the
 * layout can hand out (`newChatTabId`), so the drag names the intent and the drop turns it into a real tab
 * (split-layout.ts `resolveDragTab`): the blank chat the layout already holds, else a new one. It is never a
 * tab of the layout, so nothing stored or drawn ever carries it.
 */
export const NEW_CHAT_DRAG_TAB_ID = 'new-chat-drag:'

export function isTodoTabId(tabId: string): boolean {
  return tabId.startsWith(TODO_TAB_PREFIX)
}

export function isTodosTabId(tabId: string): boolean {
  return tabId === TODOS_TAB_ID
}

export function isCalendarTabId(tabId: string): boolean {
  return tabId === CALENDAR_TAB_ID
}

/** A sub-board tab: the prefix and a valid Todo id, the same test parseTodoBoardTabId makes. */
export function isTodoBoardTabId(tabId: string): boolean {
  return parseTodoBoardTabId(tabId) !== null
}

/** A `todo-board:` id that names no valid Todo, so no tab can show it: nothing a stored layout should keep. */
export function isMalformedTodoBoardTabId(tabId: string): boolean {
  return tabId.startsWith(TODO_BOARD_TAB_PREFIX) && !isTodoBoardTabId(tabId)
}

export function isNewChatTabId(tabId: string): boolean {
  return tabId.startsWith(NEW_CHAT_TAB_PREFIX)
}

export function todoTabId(todoId: string): string {
  return `${TODO_TAB_PREFIX}${todoId}`
}

export function parseTodoTabId(tabId: string): string | null {
  return isTodoTabId(tabId) ? tabId.slice(TODO_TAB_PREFIX.length) || null : null
}

export function todoBoardTabId(todoId: string): string {
  return `${TODO_BOARD_TAB_PREFIX}${todoId}`
}

/** The Todo a sub-board tab shows, or null for any other id and for one that names no valid Todo id. */
export function parseTodoBoardTabId(tabId: string): string | null {
  if (!tabId.startsWith(TODO_BOARD_TAB_PREFIX)) return null
  const todoId = tabId.slice(TODO_BOARD_TAB_PREFIX.length)
  return isTodoId(todoId) ? todoId : null
}

/** A new chat's tab: `serial` keeps two blank composers apart; `employee` is who it is addressed to. */
export interface NewChatTabRef {
  serial: number
  employee: string | null
}

export function newChatTabId({ serial, employee }: NewChatTabRef): string {
  const params = new URLSearchParams({ n: String(serial) })
  if (employee) params.set('employee', employee)
  return `${NEW_CHAT_TAB_PREFIX}${params.toString()}`
}

export function parseNewChatTabId(tabId: string): NewChatTabRef | null {
  if (!isNewChatTabId(tabId)) return null
  const params = new URLSearchParams(tabId.slice(NEW_CHAT_TAB_PREFIX.length))
  const serial = Number(params.get('n'))
  return Number.isInteger(serial) ? { serial, employee: params.get('employee') || null } : null
}
