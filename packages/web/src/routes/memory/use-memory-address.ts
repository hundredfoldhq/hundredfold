/* The page's state that lives in its address: which section, store, search and filters, and what is open beside the list,
 * so that a link, a reload and the back button all mean what they say. */
import { useCallback, useMemo, useRef } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import type { SuggestionKind } from "@/lib/memory-api"
import { readFilters, writeFilters, type MemoryFilters } from "./filters"
import { ACTION_WORD } from "./history"
import { SUGGESTION_KINDS } from "./review-counts"

const ADD = "add"
const ENTRY = "entry"
const TAB = "tab"

export const MEMORY_TABS = ["entries", "pinned", "review", "archive", "activity"] as const
export type MemoryTab = (typeof MEMORY_TABS)[number]

export interface ActivityFilters {
  action: string | null
  actor: string | null
}

/** Whether this history entry is one a view pushed. The window's state is read too: a tab's location holds none. */
function wasPushed(state: unknown): boolean {
  const own = state ?? (window.history.state as { usr?: unknown } | null)?.usr
  return (own as { memoryView?: boolean } | null | undefined)?.memoryView === true
}

/** The address with these set, and those given null taken out. */
function withParams(current: URLSearchParams, set: Record<string, string | null>): URLSearchParams {
  const next = new URLSearchParams(current)
  for (const [key, value] of Object.entries(set)) {
    if (value === null) next.delete(key)
    else next.set(key, value)
  }
  return next
}

const SUGGESTION = "suggestion"
const readSuggestionKind = (params: URLSearchParams): SuggestionKind | null => SUGGESTION_KINDS.find((kind) => kind === params.get(SUGGESTION)) ?? null

const readTab = (params: URLSearchParams): MemoryTab => MEMORY_TABS.find((tab) => tab === params.get(TAB)) ?? "entries"

/** As filters.ts does for the list's: an action there is none of is dropped, so a link never makes every request fail. */
const readActivity = (params: URLSearchParams): ActivityFilters => {
  const action = params.get("action")
  return { action: action && Object.hasOwn(ACTION_WORD, action) ? action : null, actor: params.get("actor") || null }
}

/** What a replaced address carries. It is still a pushed view only while a phone has one open: kept past that, closing
 *  whatever opens next would go back in history, out of the section or past a filter chosen since. */
function keptState(state: unknown, open: boolean): unknown {
  return !open && wasPushed(state) ? { memoryView: false } : state
}

/** The one way the address is written. */
function useWrite(phone: boolean) {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  // What was last asked for, which the address may not show yet: a tab's follows the window's a moment behind.
  const asked = useRef(params)
  const seen = useRef(params)
  if (seen.current !== params) seen.current = asked.current = params
  // Whoever calls these may have been handed them a while ago (an add that is slow to be answered): they always start
  // from the address as it is by then.
  const now = useRef({ setParams, navigate, state: location.state as unknown, phone })
  now.current = { setParams, navigate, state: location.state, phone }
  const change = useCallback((to: (current: URLSearchParams) => URLSearchParams, push = false) => {
    asked.current = to(asked.current)
    // A change of filter is not a place to go back to, so it replaces.
    const open = now.current.phone && (asked.current.has(ADD) || asked.current.has(ENTRY))
    now.current.setParams(asked.current, push ? { state: { memoryView: true } } : { replace: true, state: keptState(now.current.state, open) })
  }, [])
  return { params, asked, seen, now, change }
}

/**
 * What is open over or beside the list: "New entry", or one entry. `phone` says it is a view of its own there, and so a
 * place the back button leaves; beside the list it is a panel, and replacing leaves one Back to leave the page by.
 */
function useViews(phone: boolean, { asked, seen, now, change }: ReturnType<typeof useWrite>) {
  // Search words still waiting for the typing to pause (toolbar.tsx).
  const typing = useRef<string | null>(null)
  const setTyping = useCallback((q: string | null) => { typing.current = q }, [])
  // The address that going back was asked from. It is still the address until that happens.
  const left = useRef<URLSearchParams | null>(null)
  const show = useCallback((set: { add: string | null; entry: string | null }) => {
    const push = phone && !asked.current.has(ADD) && !asked.current.has(ENTRY)
    // Back returns to the list's own address, so what was typed a moment ago is written there first.
    const q = typing.current
    if (push && q !== null) change((current) => writeFilters({ ...readFilters(current), q }, current))
    change((current) => withParams(current, set), push)
  }, [asked, change, phone])
  const openAdd = useCallback(() => { if (asked.current.get(ADD) !== "1") show({ add: "1", entry: null }) }, [asked, show])
  const openEntry = useCallback((id: string) => { if (asked.current.get(ENTRY) !== id) show({ add: null, entry: id }) }, [asked, show])
  /** A pushed view goes back to where it was opened from, so the back button does not open it again. */
  const close = useCallback(() => {
    if (!wasPushed(now.current.state)) change((current) => withParams(current, { add: null, entry: null }))
    else if (left.current !== seen.current) {
      left.current = seen.current
      void now.current.navigate(-1)
    }
  }, [change, now, seen])
  const closeAdd = useCallback(() => { if (asked.current.has(ADD)) close() }, [asked, close])
  /** Only while it is still that entry: an answer about another one closes nothing. */
  const closeEntry = useCallback((id: string) => { if (asked.current.get(ENTRY) === id) close() }, [asked, close])
  return { openAdd, openEntry, closeAdd, closeEntry, setTyping }
}

export function useMemoryAddress(phone: boolean) {
  const address = useWrite(phone)
  const { params, change } = address
  const filters = useMemo(() => readFilters(params), [params])
  const tab = readTab(params)
  const adding = params.get(ADD) === "1"
  const entry = adding ? null : params.get(ENTRY) || null
  const activity = readActivity(params)
  const suggestion = readSuggestionKind(params)
  const setSuggestion = useCallback((kind: SuggestionKind | null) => change((current) => withParams(current, { [SUGGESTION]: kind })), [change])
  const setFilters = useCallback((next: MemoryFilters) => change((current) => writeFilters(next, current)), [change])
  /** Changes some of the filters and keeps whatever else has just been asked for. */
  const patchFilters = useCallback((patch: Partial<MemoryFilters>) => change((current) => writeFilters({ ...readFilters(current), ...patch }, current)), [change])
  const patchActivity = useCallback((patch: Partial<ActivityFilters>) => change((current) => withParams(current, patch)), [change])
  /** Another section, with nothing left open from this one. */
  const setTab = useCallback((next: MemoryTab) => change((current) => withParams(current, { tab: next === "entries" ? null : next, add: null, entry: null })), [change])
  return { filters, setFilters, patchFilters, tab, setTab, activity, patchActivity, suggestion, setSuggestion, adding, entry, ...useViews(phone, address) }
}
