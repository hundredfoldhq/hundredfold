import { useCallback, useEffect, useRef, useState } from "react"
import {
  getCalendarSettings,
  getGoogleStatus,
  type CalendarSettingsWire,
  type GoogleStatusWire,
} from "@/lib/google-calendar-api"

export interface GoogleCalendarData {
  settings: CalendarSettingsWire
  status: GoogleStatusWire
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** How often, and for how long, a sync just asked for is looked for. */
const SYNC_POLL_MS = 2_000
const SYNC_POLLS = 10

/** A sync runs after its request is answered: read until it has left a mark, or give up. */
function useSyncWait(reload: () => Promise<GoogleStatusWire | undefined>) {
  const poll = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(poll.current), [])

  return useCallback((before: GoogleStatusWire) => {
    clearTimeout(poll.current)
    let left = SYNC_POLLS
    const look = async () => {
      const status = await reload()
      const marked = status && (status.lastSyncAt !== before.lastSyncAt || status.lastError !== before.lastError)
      if (!marked && --left > 0) poll.current = setTimeout(() => void look(), SYNC_POLL_MS)
    }
    poll.current = setTimeout(() => void look(), SYNC_POLL_MS)
  }, [reload])
}

/** The calendar switch and the Google connection, and one place to change them from. */
export function useGoogleCalendar(refreshKey: unknown) {
  const [data, setData] = useState<GoogleCalendarData>()
  const [loadError, setLoadError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const reload = useCallback(async () => {
    try {
      const [settings, status] = await Promise.all([getCalendarSettings(), getGoogleStatus()])
      setData({ settings, status })
      setLoadError(undefined)
      return status
    } catch (err) {
      setLoadError(messageOf(err))
      return undefined
    }
  }, [])

  useEffect(() => { void reload() }, [reload, refreshKey])

  /** Run one change, then read what it left behind. True when the gateway took it. */
  const run = useCallback(async (change: () => Promise<unknown>) => {
    setBusy(true)
    setActionError(undefined)
    try {
      await change()
      await reload()
      return true
    } catch (err) {
      setActionError(messageOf(err))
      // A refusal can itself change the status (the grant is gone).
      await reload()
      return false
    } finally {
      setBusy(false)
    }
  }, [reload])

  const awaitSync = useSyncWait(reload)

  return { data, loadError, actionError, busy, reload, run, awaitSync }
}

export type GoogleCalendarActions = Pick<ReturnType<typeof useGoogleCalendar>, "busy" | "run" | "awaitSync">
