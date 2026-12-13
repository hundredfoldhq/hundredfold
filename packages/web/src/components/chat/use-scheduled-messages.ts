import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { api, type ScheduledMessageWire } from '@/lib/api'

/* A session's scheduled (send-later) messages: the pending ones, and the failed ones from the last week, re-read on
 * every `scheduled-messages:updated` for the session. A message that fires is delivered through the ordinary message
 * route, so it appears in the thread by the usual path; this list only has to drop it, which the same event does. */

export interface ScheduledMessages {
  /** Pending first (soonest due first), then failed (newest first). `sending` is the instant a row is being delivered. */
  items: readonly ScheduledMessageWire[]
  pendingCount: number
  /** Re-reads the list now (after a schedule, ahead of the event that follows it). */
  reload: () => Promise<void>
  /** Each verb REJECTS on failure, so the row that asked can say why. The list is re-read either way. */
  edit: (id: string, patch: { message?: string; sendAt?: string }) => Promise<void>
  sendNow: (id: string) => Promise<void>
  /** Cancels a pending row, or dismisses a failed one. */
  remove: (id: string) => Promise<void>
}

const EMPTY: ScheduledMessages = {
  items: [],
  pendingCount: 0,
  reload: async () => {},
  edit: async () => {},
  sendNow: async () => {},
  remove: async () => {},
}

export function orderScheduled(rows: readonly ScheduledMessageWire[]): ScheduledMessageWire[] {
  const live = rows.filter((row) => row.status === 'pending' || row.status === 'sending')
    .sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt))
  const failed = rows.filter((row) => row.status === 'failed')
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  return [...live, ...failed]
}

export function useScheduledMessages(
  sessionId: string | null,
  subscribe: (fn: GatewayEventListener) => () => void,
): ScheduledMessages {
  const [rows, setRows] = useState<readonly ScheduledMessageWire[]>([])

  const refresh = useCallback(async () => {
    if (!sessionId) return setRows([])
    try {
      const { scheduledMessages } = await api.listScheduledMessages(sessionId)
      setRows(orderScheduled(scheduledMessages))
    } catch {
      // Non-fatal: the strip keeps what the last good read said and the next event re-reads.
    }
  }, [sessionId])

  useEffect(() => {
    setRows([])
    void refresh()
  }, [refresh])

  useEffect(() => subscribe((frame) => {
    if (frame.event !== 'scheduled-messages:updated' || frame.payload.sessionId !== sessionId) return
    void refresh()
  }), [subscribe, sessionId, refresh])

  const act = useCallback(async (run: () => Promise<unknown>) => {
    try {
      await run()
    } finally {
      await refresh()
    }
  }, [refresh])

  return useMemo<ScheduledMessages>(() => sessionId === null ? EMPTY : {
    items: rows,
    pendingCount: rows.filter((row) => row.status === 'pending' || row.status === 'sending').length,
    reload: refresh,
    edit: (id, patch) => act(() => api.updateScheduledMessage(id, patch)),
    sendNow: (id) => act(() => api.sendScheduledMessageNow(id)),
    remove: (id) => act(() => api.deleteScheduledMessage(id)),
  }, [sessionId, rows, act, refresh])
}

/** A scheduled message that leaves the list without failing was delivered (or cancelled): the transcript is re-read, so a
 *  message sent by the clock appears in an open chat the way one typed there does. A send is not announced to the page
 *  as a turn of its own, so the list leaving is the signal; a cancel re-reads too, which costs nothing and changes nothing. */
export function useReloadOnDelivery(items: readonly ScheduledMessageWire[], sessionId: string | null, reload: () => void) {
  const live = useRef<ReadonlySet<string>>(new Set())
  const reloadRef = useRef(reload)
  reloadRef.current = reload
  useEffect(() => { live.current = new Set() }, [sessionId])
  useEffect(() => {
    const present = new Set(items.map((row) => row.id))
    const left = [...live.current].some((id) => !present.has(id))
    live.current = new Set(items.filter((row) => row.status === 'pending' || row.status === 'sending').map((row) => row.id))
    if (left) reloadRef.current()
  }, [items])
}
