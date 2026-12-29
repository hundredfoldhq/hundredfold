/* The page's state that lives in its address: which store, the search and filters, and whether "New entry" is open, so
 * that a link, a reload and the back button all mean what they say. */
import { useCallback, useMemo } from "react"
import { useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { readFilters, writeFilters, type MemoryFilters } from "./filters"

const ADD = "add"

export function useMemoryAddress() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const filters = useMemo(() => readFilters(params), [params])
  const adding = params.get(ADD) === "1"
  // A change of filter is not a place to go back to, so it replaces.
  const setFilters = useCallback((next: MemoryFilters) => {
    setParams((current) => writeFilters(next, current), { replace: true, state: location.state })
  }, [setParams, location.state])
  const openAdd = useCallback(() => {
    setParams((current) => { const next = new URLSearchParams(current); next.set(ADD, "1"); return next }, { state: { memoryAdd: true } })
  }, [setParams])
  /** Back where it was opened from, so the back button does not open it again; a link or a reload has nowhere to go back to. */
  const closeAdd = useCallback(() => {
    if ((location.state as { memoryAdd?: boolean } | null)?.memoryAdd) void navigate(-1)
    else setParams((current) => { const next = new URLSearchParams(current); next.delete(ADD); return next }, { replace: true })
  }, [location.state, navigate, setParams])
  return { filters, setFilters, adding, openAdd, closeAdd }
}
