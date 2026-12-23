import { useCallback, useEffect, useRef, useState } from "react"
import { legalTargets } from "@/lib/legal-targets"
import type { WorkItemStatusWire } from "@/lib/api"

const CALLOUT_MS = 6_000
/** Longer with a way back in it: time to notice the wrong card was closed and reach for Undo. */
const UNDO_CALLOUT_MS = 8_000

interface Undo {
  todoId: string
  run: () => void
}

interface Callout {
  message: string
  undo?: Undo
}

/**
 * Whether closing a Todo as done can be taken back in one move. It can when the gateway reopens a done Todo straight to
 * the status it had: from in progress or blocked it does not, and Undo would leave the Todo somewhere else. A board
 * member reopens to backlog alone. A close that took open sub-Todos with it is not one move to take back either.
 */
export function canUndoDone(from: WorkItemStatusWire, { cascade, member }: { cascade: boolean; member: boolean }): boolean {
  if (cascade) return false
  if (member) return from === "backlog"
  return legalTargets("done").some((target) => target.status === from)
}

/** The board's one line of news. A new message replaces the last, and `retractUndo` takes an Undo back once its Todo has moved again. */
export function useBoardCallout() {
  const [callout, setCallout] = useState<Callout | null>(null)
  const timer = useRef<number | null>(null)
  const stop = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }, [])
  const announce = useCallback((message: string, undo?: Undo) => {
    setCallout({ message, undo })
    stop()
    timer.current = window.setTimeout(() => setCallout(null), undo ? UNDO_CALLOUT_MS : CALLOUT_MS)
  }, [stop])
  const retractUndo = useCallback((todoId: string) => {
    setCallout((current) => (current?.undo?.todoId === todoId ? null : current))
  }, [])
  useEffect(() => stop, [stop])
  return { callout, announce, retractUndo }
}

export function BoardCallout({ callout, embedded }: { callout: Callout | null; embedded: boolean }) {
  if (!callout) return null
  const { message, undo } = callout
  return (
    <div
      role="status"
      data-testid="board-callout"
      className={`${embedded ? "absolute" : "fixed"} bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-[var(--radius-lg)] bg-overlay ${undo ? "py-1.5 pl-4 pr-1.5" : "px-4 py-2.5"} shadow-overlay text-[length:var(--text-footnote)] text-[var(--text-primary)]`}
    >
      <span>{message}</span>
      {undo && (
        <button
          type="button"
          data-testid="board-callout-undo"
          onClick={undo.run}
          className="h-[34px] shrink-0 cursor-pointer rounded-full bg-[var(--fill-tertiary)] px-[var(--space-3)] font-[var(--weight-semibold)] text-[var(--accent)] transition-[background-color,scale] duration-150 ease-[var(--ease-smooth)] active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] max-md:h-11"
        >
          Undo
        </button>
      )}
    </div>
  )
}
