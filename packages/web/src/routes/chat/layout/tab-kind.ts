import { parseFileTabId, type FileTabRef } from './file-tab'
import { parseSubagentTabId, type SubagentTabRef } from './subagent-tab'
import { parseViewTabId, type ViewTabRef } from './view-tab'
import { tabKindOf, type TabKindName } from '@/components/shell/tabs/registry'
import { parseAppTabId, type AppTabRef } from '@/components/shell/tabs/app-tabs'
import { parseCustomAppDragId, parseCustomAppTabId, type CustomAppTabRef } from '@/apps/app-tabs'
import { parseNoteTabId, type NoteRef } from '@/routes/notes/note-address'
import { NEW_CHAT_DRAG_TAB_ID, isCalendarTabId, isTodosTabId, parseBoardTabId, parseTodoBoardTabId, parseTodoTabId } from './core-tab-ids'

export * from './core-tab-ids'

/**
 * The kinds of tab the split layout holds, as the layout code names them. The kinds themselves are the
 * tab-kind registry's (components/shell/tabs/registry.ts): these predicates are wrappers over it. The
 * layout keeps tabs as plain strings, so every kind but a session is an id in its own prefixed namespace,
 * which a session id never carries:
 *
 * - a chat: a session id (a terminal session too: it is drawn as a console, but its tab is the same kind);
 * - a new chat (`new:`): a blank composer that becomes a chat on its first send. Like a chat it is
 *   its pane's identity when shown (its own composer pane, not drawn over a chat that stays mounted),
 *   but it is no session: the route and the working set never see it;
 * - a document (file-tab.ts `file:`, `todo:`, subagent-tab.ts `subagent:`, view-tab.ts `view:`, and the `image:` it replaced): something read beside a chat. It is shown over its
 *   group's chat, which stays mounted under it, or, dragged out, in a pane of its own;
 * - the Todos board (`todos:`): one tab at most, the board the Todos screen shows. It is drawn as a
 *   document is, but belongs to no chat: it is opened on its own, not from a link in one;
 * - the calendar (`calendar:`): one tab at most, drawn and opened as the Todos board's is;
 * - a Todo's sub-board (`todo-board:`): one Todo's sub-Todos as a board, pinned beside the chat. One tab per
 *   Todo; it keeps its own depth and filters (routes/todos/board/sub-board-tab-state.ts);
 * - a board of its own (`board:`): any board in a tab, one per board, departments and projects. It keeps the rest of
 *   its filters (routes/todos/board/board-tab-state.ts);
 * - a custom app's full view (`apps:<id>`): drawn as an app page is, in the same first place in its group;
 * - an app page (`app:`): a rail destination such as Settings or Cron (components/shell/tabs/app-tabs.ts), one
 *   tab per page, drawn as a document is and first in its group;
 * - a note (`note:`, routes/notes/note-address.ts): one tab a note, drawn and opened as a document is. Like the
 *   boards it belongs to no chat;
 * - unknown: an id whose prefix no kind owns, or that its owner cannot read. Nothing draws it, and a
 *   restored layout drops it rather than open it as a chat.
 */
export type PaneTabKind = 'chat' | 'new-chat' | 'file' | 'todo' | 'subagent' | 'view' | 'todos' | 'calendar' | 'todo-board' | 'board' | 'app' | 'note' | 'unknown'

const PANE_KIND: Record<TabKindName, PaneTabKind> = {
  session: 'chat', 'new-chat': 'new-chat', file: 'file', todo: 'todo', subagent: 'subagent', view: 'view', todos: 'todos', calendar: 'calendar', 'todo-board': 'todo-board', board: 'board', app: 'app', apps: 'app', note: 'note',
}

const DOC_KINDS: ReadonlySet<PaneTabKind> = new Set(['file', 'todo', 'subagent', 'view', 'todos', 'calendar', 'todo-board', 'board', 'app', 'note'])

/** A file, a Todo, a sub-agent, a gateway file, the Todos board, the calendar, a Todo's sub-board, a board of its own, an app page or a note: a tab shown over its group's chat rather than a pane of its own. */
export function isDocTabId(tabId: string): boolean {
  return DOC_KINDS.has(paneTabKind(tabId))
}

/** A session: the only kind the working set knows. */
export function isChatTabId(tabId: string): boolean {
  return paneTabKind(tabId) === 'chat'
}

/**
 * The tabs a drag may bring into the layout from outside it, where every other non-chat tab dragged in is
 * refused as a stale drop: the page tabs and the calendar (a rail item, a sidebar's View all), a note (its row in
 * the notes sidebar) and a new chat (the rail's Chats item, the New chat button). A built-in page's tab is a singleton, so one already open is moved
 * instead; a custom app's rail item opens another.
 */
export function opensFromOutside(tabId: string): boolean {
  const kind = paneTabKind(tabId)
  return kind === 'app' || kind === 'note' || kind === 'todos' || kind === 'calendar' || kind === 'new-chat' || tabId === NEW_CHAT_DRAG_TAB_ID || parseCustomAppDragId(tabId) !== null
}

export function paneTabKind(tabId: string): PaneTabKind {
  const kind = tabKindOf(tabId)
  return kind ? PANE_KIND[kind] : 'unknown'
}

/** What a document tab shows. */
export type DocTabRef = { kind: 'file'; file: FileTabRef } | { kind: 'todo'; todoId: string } | { kind: 'subagent'; subagent: SubagentTabRef } | { kind: 'view'; view: ViewTabRef } | { kind: 'todos' } | { kind: 'calendar' } | { kind: 'todo-board'; todoId: string } | { kind: 'board'; tabId: string } | { kind: 'app'; tabId: string; app: AppTabRef | { page: 'custom'; custom: CustomAppTabRef } } | { kind: 'note'; tabId: string; note: NoteRef }

/** The tabs of the boards and the calendar, whose ids name no file, Todo or session. */
function parseScreenTabId(tabId: string): DocTabRef | null {
  if (isTodosTabId(tabId)) return { kind: 'todos' }
  if (isCalendarTabId(tabId)) return { kind: 'calendar' }
  return parseBoardTabId(tabId) ? { kind: 'board', tabId } : null
}

export function parseDocTabId(tabId: string): DocTabRef | null {
  const screen = parseScreenTabId(tabId)
  if (screen) return screen
  const file = parseFileTabId(tabId)
  if (file) return { kind: 'file', file }
  const todoId = parseTodoTabId(tabId)
  if (todoId) return { kind: 'todo', todoId }
  const boardOf = parseTodoBoardTabId(tabId)
  if (boardOf) return { kind: 'todo-board', todoId: boardOf }
  const view = parseViewTabId(tabId)
  if (view) return { kind: 'view', view }
  const app = parseAppTabId(tabId)
  if (app) return { kind: 'app', tabId, app }
  const note = parseNoteTabId(tabId)
  if (note) return { kind: 'note', tabId, note }
  const custom = parseCustomAppTabId(tabId)
  if (custom) return { kind: 'app', tabId, app: { page: 'custom', custom } }
  const subagent = parseSubagentTabId(tabId)
  return subagent ? { kind: 'subagent', subagent } : null
}
