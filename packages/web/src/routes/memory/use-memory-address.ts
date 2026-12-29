/* The page's state that lives in its address: which store, the search and filters, and whether "New entry" is open, so
 * that a link, a reload and the back button all mean what they say. */
import { useCallback, useMemo, useRef } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { readFilters, writeFilters, type MemoryFilters } from "./filters"

const ADD = "add"

/** Whether this history entry is one "New entry" pushed. The window's state is read too: a tab's location holds none. */
function wasPushed(state: unknown): boolean {
  const own = state ?? (window.history.state as { usr?: unknown } | null)?.usr
  return (own as { memoryAdd?: boolean } | null | undefined)?.memoryAdd === true
}

function withAdd(current: URLSearchParams, adding: boolean): URLSearchParams {
  const next = new URLSearchParams(current)
  if (adding) next.set(ADD, "1")
  else next.delete(ADD)
  return next
}

/** `phone` says "New entry" is a view of its own there, and so a place the back button leaves. */
export function useMemoryAddress(phone: boolean) {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const filters = useMemo(() => readFilters(params), [params])
  const adding = params.get(ADD) === "1"
  // What was last asked for, which the address may not show yet: a tab's follows the window's a moment behind.
  const asked = useRef(params)
  const seen = useRef(params)
  if (seen.current !== params) seen.current = asked.current = params
  // Whoever calls these may have been handed them a while ago (an add that is slow to be answered): they always start
  // from the address as it is by then.
  const now = useRef({ setParams, navigate, state: location.state as unknown })
  now.current = { setParams, navigate, state: location.state }
  const change = useCallback((to: (current: URLSearchParams) => URLSearchParams, push = false) => {
    asked.current = to(asked.current)
    // A change of filter is not a place to go back to, so it replaces.
    now.current.setParams(asked.current, push ? { state: { memoryAdd: true } } : { replace: true, state: now.current.state })
  }, [])
  const setFilters = useCallback((next: MemoryFilters) => change((current) => writeFilters(next, current)), [change])
  /** Changes some of the filters and keeps whatever else has just been asked for. */
  const patchFilters = useCallback((patch: Partial<MemoryFilters>) => change((current) => writeFilters({ ...readFilters(current), ...patch }, current)), [change])
  const openAdd = useCallback(() => {
    // Beside the list it is a panel, not a place: replacing leaves one Back to leave the page by.
    if (asked.current.get(ADD) !== "1") change((current) => withAdd(current, true), phone)
  }, [change, phone])
  /** A pushed view goes back to where it was opened from, so the back button does not open it again. */
  const closeAdd = useCallback(() => {
    if (wasPushed(now.current.state)) void now.current.navigate(-1)
    else change((current) => withAdd(current, false))
  }, [change])
  return { filters, setFilters, patchFilters, adding, openAdd, closeAdd }
}
