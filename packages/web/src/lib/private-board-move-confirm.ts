import { useSyncExternalStore } from "react"

/* Moving a Todo off a private board to one with other readers shows it to them, so the gateway refuses it until it
 * is confirmed (`409 private_board_move`). The write goes through `confirmingPrivateMove`, which asks once, in one
 * dialog (`PrivateBoardMoveHost`, mounted once per app), and sends it again with the confirmation. */

/** The person said no: nothing was moved, and there is no failure to report. */
export class BoardMoveCancelled extends Error {
  constructor() {
    super("The move was not confirmed")
    this.name = "BoardMoveCancelled"
  }
}

export interface PrivateMoveRequest {
  settle: (confirmed: boolean) => void
}

let pending: PrivateMoveRequest | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())

function ask(): Promise<boolean> {
  pending?.settle(false)
  return new Promise<boolean>((resolve) => {
    const request: PrivateMoveRequest = {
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

/** Run a write that may move a Todo off a private board. `run(false)` first; on the refusal, `run(true)` once confirmed. */
export async function confirmingPrivateMove<T>(run: (confirm: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(false)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "private_board_move") throw error
    if (!(await ask())) throw new BoardMoveCancelled()
    return run(true)
  }
}

export function usePendingPrivateMove(): PrivateMoveRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => pending,
    () => null,
  )
}
