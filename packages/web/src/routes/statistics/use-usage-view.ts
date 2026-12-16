import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { applyUsageView, browserTimeZone, localToday, parseUsageView, usageRequest, type UsageView } from "./usage-view"

/** Today's local day, moved on when the page comes back to the foreground after midnight. */
function useLocalToday(): string {
  const [today, setToday] = useState(() => localToday())
  useEffect(() => {
    const refresh = () => setToday(localToday())
    document.addEventListener("visibilitychange", refresh)
    window.addEventListener("focus", refresh)
    return () => {
      document.removeEventListener("visibilitychange", refresh)
      window.removeEventListener("focus", refresh)
    }
  }, [])
  return today
}

/**
 * The screen's filters, held in the address and nowhere else. A change replaces the entry rather than pushing one
 * (the address stays shareable and Back goes where it went before the screen). Each change is built from the newest
 * address written, which the router has not rendered yet when two changes come in one tick, so both land.
 */
export function useUsageView() {
  const [params, setParams] = useSearchParams()
  const newest = useRef(params)
  const drawn = useRef(params)
  // Only an address that has moved replaces the newest: a render for another reason, while a change is on its way, still
  // has the old one, and the next change would be built without the one before it.
  if (drawn.current !== params) {
    drawn.current = params
    newest.current = params
  }
  const today = useLocalToday()
  const timeZone = useMemo(browserTimeZone, [])
  const view = useMemo(() => parseUsageView(params), [params])
  const update = useCallback(
    (change: (current: UsageView) => UsageView) => {
      const next = applyUsageView(newest.current, change(parseUsageView(newest.current)))
      newest.current = next
      setParams(next, { replace: true })
    },
    [setParams],
  )
  const request = useMemo(() => usageRequest(view, today, timeZone), [view, today, timeZone])
  return { view, update, request, today, timeZone }
}
