import { useSyncExternalStore } from "react"
import type { WorkItemStatusWire } from "./api"

/* Closing a Todo that has open sub-Todos closes them with it (`cascade`), and
 * every board route that offers that close (the card menu, the Move to… menu,
 * the Todo page's status picker and its sub-task rows, the Needs-you menu, the
 * quick pickers) commits it through `runConfirmingCascade`. One question, one
 * dialog (`CascadeCloseHost`, mounted once per app), asked before anything
 * moves: a route that skipped it would be the accident this exists to stop. */

export interface CascadeCloseRequest {
  id: string
  status: WorkItemStatusWire
  settle: (confirmed: boolean) => void
}

let pending: CascadeCloseRequest | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())

/** Ask the person whether to go ahead. Resolves `true` on Confirm and `false` on
 *  Cancel, Escape or a newer question replacing this one. */
export function confirmCascadeClose(id: string, status: WorkItemStatusWire = "done"): Promise<boolean> {
  pending?.settle(false)
  return new Promise<boolean>((resolve) => {
    const request: CascadeCloseRequest = {
      id,
      status,
      settle: (confirmed) => {
        if (pending === request) {
          pending = null
          emit()
        }
        resolve(confirmed)
      },
    }
    pending = request
    emit()
  })
}

/** Commit a move, asking first when it is a cascade close. A move that closes
 *  nothing else runs straight away, as it always did. */
export function runConfirmingCascade(
  cascade: boolean | undefined,
  id: string,
  status: WorkItemStatusWire,
  run: () => void,
): void {
  if (!cascade) return run()
  void confirmCascadeClose(id, status).then((confirmed) => {
    if (confirmed) run()
  })
}

export function usePendingCascadeClose(): CascadeCloseRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => pending,
    () => null,
  )
}
