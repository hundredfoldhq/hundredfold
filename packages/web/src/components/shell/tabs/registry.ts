import { isTodoId } from '@/lib/todo-id'
import { viewHref, viewQueryFile } from '@/lib/gateway-file'
import { isTerminalSession } from '@/lib/terminal-session'
import {
  CALENDAR_TAB_ID,
  CALENDAR_TAB_TITLE,
  TODOS_TAB_ID,
  TODOS_TAB_TITLE,
  newChatTabId,
  parseNewChatTabId,
  boardTabIdOf,
  parseBoardTabId,
  parseTodoBoardTabId,
  parseTodoTabId,
  todoBoardTabId,
  todoTabId,
  type BoardTabRef,
  type NewChatTabRef,
} from '@/routes/chat/layout/core-tab-ids'
import { fileTabId, fileTabTitle, parseFileTabId, type FileTabRef } from '@/routes/chat/layout/file-tab'
import { parseSubagentTabId, subagentTabId, subagentTabTitle, type SubagentTabRef } from '@/routes/chat/layout/subagent-tab'
import { parseViewTabId, viewTabId, viewTabTitle, type ViewTabRef } from '@/routes/chat/layout/view-tab'
import { APP_PAGES, appPage, appTabId, parseAppTabId, type AppTabRef } from './app-tabs'
import { customAppTabId, customAppTabPath, matchCustomAppPath, parseCustomAppTabId, type CustomAppTabRef, type CustomAppTabState } from '@/apps/app-tabs'
import { appRow } from '@/apps/directory'
import { noteAt, noteHref, noteLook, noteTabId, parseNoteTabId, type NoteRef } from '@/routes/notes/note-address'

/**
 * The tab-kind registry: every kind of tab the layout holds, as one record each (plan D5, data-model
 * "Registry entry"). The layout keeps tabs as plain string ids; this is what turns an id into its kind,
 * its canonical path, its title and its glyph, and a path back into an id.
 *
 * The id rule: an id matching `^[a-z][a-z0-9-]*:` belongs to the kind that owns that prefix. One no kind
 * owns, or that its owner cannot parse, is unknown and is dropped when a stored layout is restored. An id
 * with no such prefix is a session (session ids are UUIDs, with no colon). A session is drawn as a chat or,
 * when it is a terminal, as a console, by its session record (`ctx.session`), so console tabs keep bare ids.
 */

/** The session behind a bare session id, as the sessions list carries it. */
export interface SessionSummary {
  id?: unknown
  title?: unknown
  engine?: unknown
  source?: unknown
}

export interface TabContext {
  /** The session behind a bare session id, from the sessions query cache; undefined until it loads. */
  session(id: string): SessionSummary | undefined
}

export const NO_TAB_CONTEXT: TabContext = { session: () => undefined }

/** The glyph a tab is drawn with; the shell maps each name to an icon. */
export type TabIconName =
  | 'chat' | 'console' | 'new-chat' | 'file' | 'view' | 'todo' | 'todo-board' | 'board' | 'todos' | 'calendar' | 'subagent'
  | 'settings' | 'org' | 'cron' | 'limits' | 'memory' | 'statistics' | 'notes' | 'auto-dispatch' | 'work' | 'hooks' | 'logs' | 'skills' | 'custom-app'
  | 'note-page' | 'note-canvas' | 'note-markdown'

export interface TabLocation {
  pathname: string
  search: string
}

export interface TabKindDef<Ref, State = unknown> {
  kind: TabKindName
  /** The id prefixes this kind owns. Empty only for the session kind. */
  prefixes: readonly string[]
  parse(tabId: string): Ref | null
  idOf(ref: Ref): string
  /** One tab at most per id. Every kind is, as ids dedupe; app kinds are also one per page. */
  singleton: boolean
  matchPath(location: TabLocation): { ref: Ref; state?: State } | null
  /** Null: the tab is not deep-linkable, so focusing it leaves the URL where it was. */
  toPath(ref: Ref, state: State | undefined, ctx: TabContext): string | null
  title(ref: Ref, state: State | undefined, ctx: TabContext): string
  icon(ref: Ref, ctx: TabContext): TabIconName
  /** The narrowest pane the kind is usable in, in px (plan D11). */
  minWidth?: number
}

export type TabKindName = 'session' | 'new-chat' | 'file' | 'view' | 'todo' | 'todo-board' | 'board' | 'todos' | 'calendar' | 'subagent' | 'app' | 'apps' | 'note'

export const DEFAULT_TAB_MIN_WIDTH = 360

/** `^[a-z][a-z0-9-]*:`: the shape of a kind's prefix. */
const PREFIX_PATTERN = /^[a-z][a-z0-9-]*:/

/** The query a chat's canonical path carries (components/chat/chat-route-helpers.ts sessionPath). */
const SESSION_PARAM = 'session'

const NOTHING = (): null => null

export interface SessionTabRef { sessionId: string }
export interface TodosTabState { board?: string }

const sessionKind: TabKindDef<SessionTabRef> = {
  kind: 'session',
  prefixes: [],
  parse: (tabId) => (tabId && !PREFIX_PATTERN.test(tabId) ? { sessionId: tabId } : null),
  idOf: ({ sessionId }) => sessionId,
  singleton: true,
  matchPath: ({ pathname, search }) => {
    if (pathname !== '/') return null
    const sessionId = new URLSearchParams(search).get(SESSION_PARAM)?.trim()
    return sessionId && !PREFIX_PATTERN.test(sessionId) ? { ref: { sessionId } } : null
  },
  toPath: ({ sessionId }) => `/?${SESSION_PARAM}=${encodeURIComponent(sessionId)}`,
  title: ({ sessionId }, _state, ctx) => {
    const session = ctx.session(sessionId)
    const title = session?.title
    if (typeof title === 'string' && title) return title
    return isTerminalSession(session) ? 'Console' : 'Chat'
  },
  icon: ({ sessionId }, ctx) => (isTerminalSession(ctx.session(sessionId)) ? 'console' : 'chat'),
}

const newChatKind: TabKindDef<NewChatTabRef> = {
  kind: 'new-chat',
  prefixes: ['new:'],
  parse: parseNewChatTabId,
  idOf: newChatTabId,
  singleton: false,
  matchPath: NOTHING,
  // A blank composer has no address of its own: the bare route is the composer the page draws, not this tab.
  toPath: NOTHING,
  title: () => 'New chat',
  icon: () => 'new-chat',
}

const fileKind: TabKindDef<FileTabRef> = {
  kind: 'file',
  prefixes: ['file:'],
  parse: parseFileTabId,
  idOf: fileTabId,
  singleton: true,
  matchPath: NOTHING,
  toPath: NOTHING,
  title: ({ path }) => fileTabTitle(path),
  icon: () => 'file',
}

const viewKind: TabKindDef<ViewTabRef> = {
  kind: 'view',
  // `image:` is the legacy prefix of the same kind (view-tab.ts).
  prefixes: ['view:', 'image:'],
  parse: parseViewTabId,
  idOf: viewTabId,
  singleton: true,
  matchPath: ({ pathname, search }) => {
    if (pathname !== '/view') return null
    const file = viewQueryFile(search)
    return file ? { ref: file } : null
  },
  toPath: (ref) => viewHref(ref),
  title: (ref) => viewTabTitle(ref),
  icon: () => 'view',
}

const todoKind: TabKindDef<{ todoId: string }> = {
  kind: 'todo',
  prefixes: ['todo:'],
  parse: (tabId) => {
    const todoId = parseTodoTabId(tabId)
    return todoId ? { todoId } : null
  },
  idOf: ({ todoId }) => todoTabId(todoId),
  singleton: true,
  matchPath: ({ pathname }) => {
    const match = /^\/todos\/([^/]+)$/.exec(pathname)
    const todoId = match ? decodeURIComponent(match[1]) : null
    return todoId && isTodoId(todoId) ? { ref: { todoId } } : null
  },
  toPath: ({ todoId }) => `/todos/${encodeURIComponent(todoId)}`,
  title: ({ todoId }) => todoId,
  icon: () => 'todo',
}

const todoBoardKind: TabKindDef<{ todoId: string }> = {
  kind: 'todo-board',
  prefixes: ['todo-board:'],
  parse: (tabId) => {
    const todoId = parseTodoBoardTabId(tabId)
    return todoId ? { todoId } : null
  },
  idOf: ({ todoId }) => todoBoardTabId(todoId),
  singleton: true,
  matchPath: NOTHING,
  toPath: NOTHING,
  title: ({ todoId }) => `Board · ${todoId}`,
  icon: () => 'todo-board',
}

/** A board of its own. What it is called comes from the departments and projects (routes/todos/board/board-tab-name.ts),
 *  which the strips read; here it is just a board. */
const boardKind: TabKindDef<BoardTabRef> = {
  kind: 'board',
  prefixes: ['board:'],
  parse: parseBoardTabId,
  idOf: boardTabIdOf,
  singleton: true,
  matchPath: NOTHING,
  toPath: NOTHING,
  title: () => 'Board',
  icon: () => 'board',
}

const todosKind: TabKindDef<Record<string, never>, TodosTabState> = {
  kind: 'todos',
  prefixes: ['todos:'],
  parse: (tabId) => (tabId === TODOS_TAB_ID ? {} : null),
  idOf: () => TODOS_TAB_ID,
  singleton: true,
  matchPath: ({ pathname }) => {
    if (pathname === '/todos' || pathname === '/kanban') return { ref: {} }
    const match = /^\/todos\/b\/([^/]+)$/.exec(pathname)
    return match ? { ref: {}, state: { board: decodeURIComponent(match[1]) } } : null
  },
  toPath: (_ref, state) => (state?.board ? `/todos/b/${encodeURIComponent(state.board)}` : '/todos'),
  title: () => TODOS_TAB_TITLE,
  icon: () => 'todos',
}

const calendarKind: TabKindDef<Record<string, never>> = {
  kind: 'calendar',
  prefixes: ['calendar:'],
  parse: (tabId) => (tabId === CALENDAR_TAB_ID ? {} : null),
  idOf: () => CALENDAR_TAB_ID,
  singleton: true,
  matchPath: ({ pathname }) => (pathname === '/calendar' ? { ref: {} } : null),
  toPath: () => '/calendar',
  title: () => CALENDAR_TAB_TITLE,
  icon: () => 'calendar',
}

const subagentKind: TabKindDef<SubagentTabRef> = {
  kind: 'subagent',
  prefixes: ['subagent:'],
  parse: parseSubagentTabId,
  idOf: subagentTabId,
  singleton: true,
  matchPath: NOTHING,
  toPath: NOTHING,
  title: (ref) => subagentTabTitle(ref),
  icon: () => 'subagent',
}

const appKind: TabKindDef<AppTabRef, Record<string, unknown>> = {
  kind: 'app',
  prefixes: ['app:'],
  parse: parseAppTabId,
  idOf: appTabId,
  singleton: true,
  // A page's query (a list's filters, a selected row) is its tab's too: kept as `search`, so a tab in the
  // background shows what it showed when it was last in front, and its URL comes back whole.
  matchPath: (location) => {
    for (const page of APP_PAGES) {
      const match = page.matchPath(location.pathname)
      if (match) return { ref: { page: page.id }, state: location.search ? { ...match.state, search: location.search } : match.state }
    }
    return null
  },
  toPath: (ref, state) => {
    const search = typeof state?.search === 'string' && state.search.startsWith('?') ? state.search : ''
    return `${appPage(ref).toPath(state)}${search}`
  },
  title: (ref) => appPage(ref).title,
  icon: (ref) => appPage(ref).icon,
}

/** A custom app's full view (`apps:<id>`): its address is `/apps/<id>` and below, its name and icon the app's own. */
const appsKind: TabKindDef<CustomAppTabRef, CustomAppTabState> = {
  kind: 'apps',
  prefixes: ['apps:'],
  parse: parseCustomAppTabId,
  idOf: ({ appId, serial }) => customAppTabId(appId, serial),
  singleton: false,
  // The query is the view's, kept with the tab as a page's is.
  matchPath: (location) => {
    const match = matchCustomAppPath(location.pathname)
    if (!match) return null
    return { ref: match.ref, state: location.search ? { ...match.state, search: location.search } : match.state }
  },
  toPath: (ref, state) => customAppTabPath(ref, state),
  title: ({ appId }) => appRow(appId)?.name || appId,
  icon: () => 'custom-app',
}

/** A note of its own: an agent's, or a person's. Its title and whether it has a canvas come from the notes lists
 *  (routes/notes/use-note-names.ts), which the strips read; here a lost or unlisted note is just "Note". */
const noteKind: TabKindDef<NoteRef> = {
  kind: 'note',
  prefixes: ['note:'],
  parse: parseNoteTabId,
  idOf: noteTabId,
  singleton: true,
  matchPath: ({ pathname }) => {
    const ref = noteAt(pathname)
    return ref ? { ref } : null
  },
  toPath: noteHref,
  title: () => 'Note',
  icon: (ref) => `note-${noteLook(ref)}`,
}

/** Every kind, the session kind last: it owns every id the others do not. */
// The defs differ in Ref and State; the registry's callers go through the helpers below, which keep a
// kind's ref with its own def, so the list is typed loosely.
export const TAB_KINDS: readonly TabKindDef<any, any>[] = [newChatKind, fileKind, viewKind, todoBoardKind, boardKind, todoKind, todosKind, calendarKind, subagentKind, noteKind, appKind, appsKind, sessionKind]

function ownerOf(tabId: string): TabKindDef<any, any> | null {
  const prefix = PREFIX_PATTERN.exec(tabId)?.[0]
  if (!prefix) return tabId ? sessionKind : null
  return TAB_KINDS.find((kind) => kind.prefixes.includes(prefix)) ?? null
}

/** The kind an id belongs to and what it names, or null for an unknown id: one whose prefix no kind owns,
 *  or whose owner cannot read it (a forged or malformed id). */
export function resolveTabId(tabId: string): { def: TabKindDef<any, any>; ref: unknown } | null {
  const def = ownerOf(tabId)
  if (!def) return null
  const ref = def.parse(tabId)
  return ref === null ? null : { def, ref }
}

export function tabKindOf(tabId: string): TabKindName | null {
  return resolveTabId(tabId)?.def.kind ?? null
}

/** Whether a stored id names nothing this build can show: dropped on restore (plan D5). */
export function isUnknownTabId(tabId: string): boolean {
  return resolveTabId(tabId) === null
}

/** The tab a location names, with the inner state it carries; null for a path no tab owns (the bare route,
 *  a page that is no tab). */
export function tabForLocation(location: TabLocation): { tabId: string; state?: unknown } | null {
  for (const def of TAB_KINDS) {
    const match = def.matchPath(location)
    if (match) return { tabId: def.idOf(match.ref), state: match.state }
  }
  return null
}

/** A tab's canonical path, or null when it has none. */
export function tabPath(tabId: string, state: unknown, ctx: TabContext = NO_TAB_CONTEXT): string | null {
  const resolved = resolveTabId(tabId)
  return resolved ? resolved.def.toPath(resolved.ref, state, ctx) : null
}

export function tabTitle(tabId: string, state: unknown, ctx: TabContext = NO_TAB_CONTEXT): string {
  const resolved = resolveTabId(tabId)
  return resolved ? resolved.def.title(resolved.ref, state, ctx) : tabId
}

export function tabIcon(tabId: string, ctx: TabContext = NO_TAB_CONTEXT): TabIconName {
  const resolved = resolveTabId(tabId)
  return resolved ? resolved.def.icon(resolved.ref, ctx) : 'chat'
}

export function tabMinWidth(tabId: string): number {
  return resolveTabId(tabId)?.def.minWidth ?? DEFAULT_TAB_MIN_WIDTH
}

/** An app tab: a page's singleton tab, ordered first in its group (plan D9). A custom app's views are app tabs too,
 *  and it may have several. */
export function isAppTabId(tabId: string): boolean {
  const kind = tabKindOf(tabId)
  return kind === 'app' || kind === 'apps'
}
