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
  const latest = useRef(filters)
  const seen = useRef(params)
  if (seen.current !== params) {
    seen.current = params
    latest.current = filters
  }
  // A change of filter is not a place to go back to, so it replaces.
  const setFilters = useCallback((next: MemoryFilters) => {
    latest.current = next
    setParams((current) => writeFilters(next, current), { replace: true, state: location.state })
  }, [setParams, location.state])
  /** Changes some of the filters and keeps whatever else has just been asked for. */
  const patchFilters = useCallback((patch: Partial<MemoryFilters>) => setFilters({ ...latest.current, ...patch }), [setFilters])
  const openAdd = useCallback(() => {
    if (adding) return
    // Beside the list it is a panel, not a place: replacing leaves one Back to leave the page by.
    setParams((current) => withAdd(current, true), phone ? { state: { memoryAdd: true } } : { replace: true, state: location.state })
  }, [adding, phone, setParams, location.state])
  /** A pushed view goes back to where it was opened from, so the back button does not open it again. */
  const closeAdd = useCallback(() => {
    if (wasPushed(location.state)) void navigate(-1)
    else setParams((current) => withAdd(current, false), { replace: true, state: location.state })
  }, [location.state, navigate, setParams])
  return { filters, setFilters, patchFilters, adding, openAdd, closeAdd }
}
