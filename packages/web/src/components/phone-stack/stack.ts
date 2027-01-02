/*
 * The phone's stack of screens, as pure transitions over the router's history. One history entry is one screen
 * (with one exception: the same view pushed again), so nothing here holds an order of its own: the history does.
 * See specs/025-phone-screens/design.md.
 */
import type { Location } from 'react-router-dom'
import { appPage, parseAppTabId, pushedViewParams, type AppTabRef } from '@/components/shell/tabs/app-tabs'
import { tabForLocation } from '@/components/shell/tabs/registry'
import { CONSOLES_SECTION } from '@/components/shell/shell-section'
import { parseTodoTabId, todoBoardTabId } from '@/routes/chat/layout/core-tab-ids'

/** What the chat list and the consoles list are called. */
export const CHATS_VIEW = 'chats'
export const CONSOLES_VIEW = 'consoles'

/** The More sheet's address. It is no screen. */
export const SHEET_PATH = '/more'

/** How many screens under the top one stay mounted. */
const KEPT_UNDER = 3

export interface HistoryEntry {
  /** The history entry this is (`history.state.key`). */
  key: string
  /** The router's own count (`history.state.idx`). */
  index: number
  /** What the screen renders against. Its key can differ from the entry's: a covered screen settles its own address. */
  location: Location
  /** The More sheet's entry: it belongs to the screen it is drawn over and is none of its own. */
  sheet?: boolean
}

export interface Screen {
  /** Stable for the screen's life; the React key. */
  id: string
  /** What it shows: `viewOf(location)`. */
  view: string
  /** Almost always one; the same view pushed again adds another. Never empty. */
  entries: HistoryEntry[]
  /** What it showed was deleted. */
  gone?: boolean
}

export type Stack = readonly Screen[]

export type Transition = 'push' | 'pop' | 'none'

export interface StackEvent {
  type: 'PUSH' | 'REPLACE' | 'POP'
  location: Location
  index: number
  /** A replace that keeps the screen although its view changed: a new chat's composer becoming the chat it created. */
  adopt?: boolean
}

export interface Reduced {
  stack: Stack
  transition: Transition
}

/** As much of a location as says what is shown. */
export interface ViewLocation {
  pathname: string
  search: string
  state?: unknown
}

/** An address as a location. */
export function locationOf(path: string, state: unknown = null, key = 'default'): Location {
  const url = new URL(path, 'http://screen.invalid')
  return { pathname: url.pathname, search: url.search, hash: url.hash, state, key }
}

const stated = (state: unknown, name: 'screen' | 'section'): unknown => (state as Record<string, unknown> | null | undefined)?.[name]

/** `/` has two lists and two kinds of link that open something over them. */
function chatRouteView({ search, state }: ViewLocation): string {
  const params = new URLSearchParams(search)
  const session = params.get('session')?.trim()
  if (session) return session
  const employee = params.get('employee')?.trim()
  if (employee) return `new:employee=${employee}`
  return stated(state, 'section') === CONSOLES_SECTION ? CONSOLES_VIEW : CHATS_VIEW
}

/** A page is the page and what its path names, plus the view it shows pushed over itself. */
function pageView(tabId: string, tabState: unknown, search: string): string | null {
  const ref = parseAppTabId(tabId)
  if (!ref) return null
  const pushed = pushedViewParams(ref, search)
  const query = pushed.length ? `?${new URLSearchParams(pushed)}` : ''
  return `${tabId}:${appPage(ref).toPath(tabState as Record<string, unknown> | undefined)}${query}`
}

/**
 * What a location shows, as one string: two locations with the same view are the same screen. It is the tab
 * registry's id, with what tells two screens of one kind apart. A query that only filters is not part of it.
 */
export function viewOf(location: ViewLocation): string {
  // What has no address of its own (a file, a sub-agent, a board of its own, a new chat) is named in the state.
  const named = stated(location.state, 'screen')
  if (typeof named === 'string' && named) return named
  if (location.pathname === '/') return chatRouteView(location)
  const tab = tabForLocation(location)
  if (!tab) return `${location.pathname}${location.search}`
  const todoId = parseTodoTabId(tab.tabId)
  if (todoId && new URLSearchParams(location.search).get('view') === 'board') return todoBoardTabId(todoId)
  return pageView(tab.tabId, tab.state, location.search) ?? tab.tabId
}

const isSheet = (location: Location) => location.pathname === SHEET_PATH

const entryOf = (event: StackEvent): HistoryEntry => ({
  key: event.location.key,
  index: event.index,
  location: event.location,
  ...(isSheet(event.location) ? { sheet: true } : {}),
})

const screenFor = (view: string, entry: HistoryEntry): Screen => ({ id: `screen-${entry.index}-${entry.key}`, view, entries: [entry] })

const withTop = (stack: Stack, top: Screen): Stack => [...stack.slice(0, -1), top]

/** The stack without the entries from `index` on, and without the screens that leaves empty. */
function before(stack: Stack, index: number): Stack {
  return stack.flatMap((screen) => {
    const entries = screen.entries.filter((entry) => entry.index < index)
    if (!entries.length) return []
    return [entries.length === screen.entries.length ? screen : { ...screen, entries }]
  })
}

/** The event's entry on top of `below`: another entry of the top screen when it shows the same view. */
function add(below: Stack, event: StackEvent): Reduced {
  const entry = entryOf(event)
  const top = below.at(-1)
  if (entry.sheet) {
    // A sheet opened cold has the chat list under it.
    const stack = top ? withTop(below, { ...top, entries: [...top.entries, entry] }) : [screenFor(CHATS_VIEW, entry)]
    return { stack, transition: 'none' }
  }
  const view = viewOf(event.location)
  if (top && !top.gone && top.view === view) return { stack: withTop(below, { ...top, entries: [...top.entries, entry] }), transition: 'none' }
  return { stack: [...below, screenFor(view, entry)], transition: below.length ? 'push' : 'none' }
}

/** The top screen with its current entry replaced by another view: a new screen in its place, or the same one. */
function swap(kept: Stack, top: Screen, under: Stack, event: StackEvent): Stack {
  const view = isSheet(event.location) ? top.view : viewOf(event.location)
  if (!event.adopt && view !== top.view) return [...under, screenFor(view, entryOf(event))]
  return withTop(kept, { id: top.id, view, entries: [...top.entries.slice(0, -1), entryOf(event)] })
}

/**
 * A replace with the view just beneath the top screen: the top screen leaves, and the entry joins the screen that
 * shows that view, which is not built twice. Null when that is not what the event is.
 */
function join(top: Screen, under: Stack, event: StackEvent): Reduced | null {
  if (event.adopt || isSheet(event.location)) return null
  const view = viewOf(event.location)
  const at = under.findLastIndex((screen) => !screen.gone)
  const target = under[at]
  if (view === top.view || target?.view !== view) return null
  // The entries of the deleted screens between the two are still in the history: they come to show the joined screen.
  const location = screenLocation(target)
  const passed = under.slice(at + 1).flatMap((screen) => screen.entries.map(({ key, index }) => ({ key, index, location })))
  return { stack: [...under.slice(0, at), { ...target, entries: [...target.entries, ...passed, entryOf(event)] }], transition: 'pop' }
}

function replace(stack: Stack, event: StackEvent): Reduced {
  const kept = before(stack, event.index + 1)
  const top = kept.at(-1)
  const current = top?.entries.at(-1)
  if (!top || current?.index !== event.index) return { stack: add(kept, event).stack, transition: 'none' }
  const rest = top.entries.slice(0, -1)
  const under = rest.length ? withTop(kept, { ...top, entries: rest }) : kept.slice(0, -1)
  // A row of the More sheet replaces the sheet's entry, which makes that row's page a pushed screen.
  if (current.sheet && !isSheet(event.location)) return add(under, event)
  // With earlier entries of its own the top screen stays under what replaces it.
  return (rest.length ? null : join(top, under, event)) ?? { stack: swap(kept, top, under, event), transition: 'none' }
}

function pop(stack: Stack, event: StackEvent): Reduced {
  const at = stack.findIndex((screen) => screen.entries.some((entry) => entry.index === event.index && entry.key === event.location.key))
  if (at >= 0) {
    const screen = stack[at]!
    const entries = screen.entries.filter((entry) => entry.index <= event.index)
    const below = stack.slice(0, at)
    return { stack: [...below, { ...screen, entries }], transition: at < stack.length - 1 ? 'pop' : 'none' }
  }
  const current = stack.at(-1)?.entries.at(-1)
  if (current && event.index > current.index) return add(stack, event)
  // An entry the stack does not know: that view as the bottom screen.
  return { stack: add([], event).stack, transition: 'none' }
}

export function reduce(stack: Stack, event: StackEvent): Reduced {
  if (event.type === 'PUSH') return add(before(stack, event.index), event)
  if (event.type === 'REPLACE') return replace(stack, event)
  return pop(stack, event)
}

/** The screen the next back would show: the one under the top, past any whose subject is gone. */
export function beneath(stack: Stack): Screen | undefined {
  for (let i = stack.length - 2; i >= 0; i--) {
    if (!stack[i]!.gone) return stack[i]
  }
  return undefined
}

/** The entry a screen shows: its last one that is not the More sheet's. */
function shownEntry(screen: Screen): HistoryEntry | undefined {
  return [...screen.entries].reverse().find((entry) => !entry.sheet)
}

/** What a screen renders against. */
export function screenLocation(screen: Screen): Location {
  return shownEntry(screen)?.location ?? locationOf('/', null, screen.entries[0]!.key)
}

/**
 * How many entries a back takes inside the custom app on top: one, while the entry under its current one is at
 * another path of that app. An app is one screen whatever its path, so its pages are only entries of that screen.
 */
export function stepsWithin(stack: Stack): number {
  const top = stack.at(-1)
  if (!top || !top.view.startsWith('apps:')) return 0
  const entries = top.entries.filter((entry) => !entry.sheet)
  const current = top.entries.at(-1)
  const under = entries.at(-2)
  if (!current || current.sheet || !under) return 0
  return under.location.pathname === current.location.pathname ? 0 : current.index - under.index
}

/**
 * How many history entries a back takes: inside a custom app to its page before, else to the next live screen;
 * 0 at the bottom.
 */
export function stepsBack(stack: Stack): number {
  const within = stepsWithin(stack)
  if (within) return within
  const target = beneath(stack)
  const current = stack.at(-1)?.entries.at(-1)
  if (!target || !current) return 0
  return current.index - (shownEntry(target) ?? target.entries.at(-1)!).index
}

/** The screens that are mounted, by id, beside `leaving`, the popped one that is still sliding out. */
export function live(stack: Stack, leaving: Screen | null = null): Set<string> {
  const top = stack.at(-1)
  const present = stack.filter((screen) => !screen.gone || screen === top)
  const wanted = present.slice(-(KEPT_UNDER + 1))
  const bottom = present[0]
  if (bottom && (bottom.view === CHATS_VIEW || bottom.view === CONSOLES_VIEW) && !wanted.includes(bottom)) wanted.unshift(bottom)
  // A view shown twice is mounted only for its uppermost screen: two panes on one chat would share its state.
  // The one sliding out holds its view until it is gone. It never has the top screen's: the stage slides none such.
  const views = new Set<string>(leaving ? [leaving.view] : [])
  const ids = new Set<string>()
  for (const screen of wanted.reverse()) {
    if (views.has(screen.view)) continue
    views.add(screen.view)
    ids.add(screen.id)
  }
  return ids
}

/** The screen's subject was deleted: on top it goes back by itself, further down it is skipped. */
export function markGone(stack: Stack, id: string): Stack {
  return stack.map((screen) => (screen.id === id && !screen.gone ? { ...screen, gone: true } : screen))
}

/** A covered screen settling its own address: the location its entry renders changes, and the window's does not. */
export function settle(stack: Stack, id: string, location: Location): Stack {
  return stack.map((screen) => {
    const entry = screen.id === id ? shownEntry(screen) : undefined
    if (!entry) return screen
    const entries = screen.entries.map((candidate) => (candidate === entry ? { ...candidate, location } : candidate))
    return { ...screen, view: viewOf(location), entries }
  })
}

/**
 * Whether a screen already shows everything an address asks for, so that going back to it is going there. A filter
 * the screen has and the address does not name stays.
 */
export function holds(shown: Location, asked: Location): boolean {
  if (shown.pathname !== asked.pathname || (asked.hash && asked.hash !== shown.hash)) return false
  const has = new URLSearchParams(shown.search)
  return [...new URLSearchParams(asked.search)].every(([name, value]) => has.getAll(name).includes(value))
}

/** The pages whose path names one thing of a list that is the page itself. */
const LISTS: Partial<Record<string, string>> = { cron: '/cron', notes: '/notes', settings: '/settings', skills: '/skills' }

/** The address one step under another, or null for the bottom of everything. */
function parentOf(path: string): string | null {
  const { pathname, search } = locationOf(path)
  if (pathname === '/') return viewOf({ pathname, search }) === CHATS_VIEW ? null : '/'
  const tab = tabForLocation({ pathname, search })
  if (!tab) return '/'
  const todoId = parseTodoTabId(tab.tabId)
  if (todoId) return new URLSearchParams(search).get('view') === 'board' ? pathname : '/todos'
  const page = parseAppTabId(tab.tabId)
  return page ? parentOfPage(page, pathname, search) : '/'
}

function parentOfPage(page: AppTabRef, pathname: string, search: string): string {
  // A view pushed over a page is over that page.
  const pushed = pushedViewParams(page, search)
  if (pushed.length) {
    const rest = new URLSearchParams(search)
    for (const [name] of pushed) rest.delete(name)
    return `${pathname}${rest.size ? `?${rest}` : ''}`
  }
  const list = LISTS[page.page]
  return list && pathname !== appPage(page).toPath(undefined) ? list : '/'
}

/**
 * The addresses under a screen that was opened cold, bottom first: the screens it would have been reached through.
 * The chain stops at the first address that is on the bottom bar, which is then the bottom screen.
 */
export function parentsOf(path: string, barItems: readonly string[]): string[] {
  const onBar = new Set(barItems.map((href) => viewOf(locationOf(href))))
  const isBottom = (address: string) => onBar.has(viewOf(locationOf(address)))
  const parents: string[] = []
  if (isBottom(path)) return parents
  for (let parent = parentOf(path); parent !== null; parent = isBottom(parent) ? null : parentOf(parent)) parents.unshift(parent)
  return parents
}
