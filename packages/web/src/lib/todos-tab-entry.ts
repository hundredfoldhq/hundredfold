/**
 * How a link opens the Todos tab of the chat page. The tab lives in the chat route's layout, so a
 * link to it is a link to that route carrying a one-shot intent: the page opens (or focuses) the
 * tab, then drops the parameter, so a reload or a copied address never replays it.
 *
 * A Todo's sub-board as a tab is asked for the same way: `/?open=todo-board:<id>`, and a gateway file (an
 * attachment) as a view tab with `/?open=view&src=<address>&name=<name>`.
 */

import { isTodoId } from './todo-id'
import { gatewayFileRef, viewHref, type GatewayFileRef } from './gateway-file'

export const OPEN_PARAM = 'open'
const OPEN_TODOS = 'todos'
const OPEN_CALENDAR = 'calendar'

/** The chat route, asking for the Todos tab. */
export const TODOS_TAB_HREF = `/?${OPEN_PARAM}=${OPEN_TODOS}`

/** The chat route, asking for the calendar's tab. */
export const CALENDAR_TAB_HREF = `/?${OPEN_PARAM}=${OPEN_CALENDAR}`

/** Whether the query string asks for the calendar's tab. */
export function hasCalendarOpenIntent(search: string): boolean {
  return new URLSearchParams(search).get(OPEN_PARAM) === OPEN_CALENDAR
}

const OPEN_TODO_BOARD_PREFIX = 'todo-board:'

/** The chat route, asking for a Todo's sub-board as a tab. */
export function todoBoardTabHref(todoId: string): string {
  return `/?${OPEN_PARAM}=${OPEN_TODO_BOARD_PREFIX}${todoId}`
}

/** The Todo whose sub-board the query string asks to open as a tab, if it asks for one and names a valid Todo id. */
export function todoBoardOpenIntent(search: string): string | null {
  const value = new URLSearchParams(search).get(OPEN_PARAM)
  if (!value?.startsWith(OPEN_TODO_BOARD_PREFIX)) return null
  const todoId = value.slice(OPEN_TODO_BOARD_PREFIX.length)
  return isTodoId(todoId) ? todoId : null
}

/** Whether the query string carries a sub-board open link at all, valid or not: a link naming no valid Todo is still
 * an intent the page consumes (drops from the address), though it opens nothing. */
export function hasTodoBoardOpenParam(search: string): boolean {
  return new URLSearchParams(search).get(OPEN_PARAM)?.startsWith(OPEN_TODO_BOARD_PREFIX) ?? false
}

/** Whether the query string asks for the Todos tab. */
export function hasTodosOpenIntent(search: string): boolean {
  return new URLSearchParams(search).get(OPEN_PARAM) === OPEN_TODOS
}

/** The query string once the intent is consumed; everything else in it stays. */
export function withoutOpenIntent(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(OPEN_PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

const OPEN_VIEW = 'view'
const VIEW_PARAMS = ['src', 'name'] as const

/** The chat route, asking for a gateway file as a tab. */
export function viewTabHref(file: GatewayFileRef): string {
  return `/?${new URLSearchParams({ [OPEN_PARAM]: OPEN_VIEW, src: file.url, name: file.name }).toString()}`
}

/** Whether the query string carries a view link at all, valid or not: a link naming no file the viewer accepts is still
 * an intent the page consumes (drops from the address), though it opens nothing. */
export function hasViewOpenParam(search: string): boolean {
  return new URLSearchParams(search).get(OPEN_PARAM) === OPEN_VIEW
}

/** The gateway file the query string asks to open as a tab, if it asks for one and the address is one the viewer accepts. */
export function viewOpenIntent(search: string): GatewayFileRef | null {
  if (!hasViewOpenParam(search)) return null
  const params = new URLSearchParams(search)
  const src = params.get('src')
  return src ? gatewayFileRef(src, params.get('name') ?? undefined) : null
}

/**
 * Where a link asking the chat page to open a tab leads on a phone, which has no tabs: the screen's own address. A
 * link that names nothing leads to the chat list. Null for a query that asks for no tab.
 */
export function intentAddress(search: string): string | null {
  if (!new URLSearchParams(search).has(OPEN_PARAM)) return null
  if (hasTodosOpenIntent(search)) return '/todos'
  if (hasCalendarOpenIntent(search)) return '/calendar'
  const board = todoBoardOpenIntent(search)
  if (board) return `/todos/${encodeURIComponent(board)}?view=board`
  const file = viewOpenIntent(search)
  return file ? viewHref(file) : '/'
}

/** The query string once a view intent is consumed: its three parameters go, everything else stays. */
export function withoutViewIntent(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(OPEN_PARAM)
  for (const key of VIEW_PARAMS) params.delete(key)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}
