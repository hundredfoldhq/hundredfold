import { useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { WorkItemDetailWire } from "@/lib/api"
import { dispatchConfigOf, setTodoAutoStart } from "@/lib/api-dispatch-config"
import { ToggleSwitch } from "@/routes/settings/shared"
import { invalidateTodoCaches } from "../todo-edit-request"

/**
 * The Todo's auto-start switch (User Story 5). The rule already lives
 * in the gateway — the board walk never starts a Todo whose dispatch config
 * says `autoStart: false` — and the route already exists; this is the first
 * place the dashboard shows or sets it. Off is the exception to the global
 * policy for this one Todo, and the only per-Todo opt-out there is.
 */
export function AutoStartRow({ detail }: { detail: WorkItemDetailWire }) {
  const qc = useQueryClient()
  const id = detail.workItem.id
  const autoStart = dispatchConfigOf(detail)?.autoStart ?? true
  // What the switch shows while a write is in flight: the value the person
  // just chose, so it flips at once instead of waiting on the network. Writes
  // go out one after another so the last flick is the one that is stored.
  const [chosen, setChosen] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const writes = useRef<Promise<void>>(Promise.resolve())
  const inFlight = useRef(0)

  const toggle = (next: boolean) => {
    setChosen(next)
    setError(null)
    inFlight.current += 1
    writes.current = writes.current.then(async () => {
      try {
        await setTodoAutoStart(id, next)
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not update auto-dispatch")
      } finally {
        inFlight.current -= 1
        if (inFlight.current === 0) {
          // The last write settled: show what the gateway holds, which also
          // rolls a refused write back.
          try {
            await invalidateTodoCaches(qc, id)
          } finally {
            setChosen(null)
          }
        }
      }
    })
  }

  const shown = chosen ?? autoStart

  return (
    <div data-testid="rail-auto-start" className="-mx-2.5 flex items-center gap-[9px] rounded-[9px] px-2.5 py-1 text-[13.5px]">
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-[var(--text-primary)]">Auto-dispatch</span>
        <span className="block text-[11.5px] text-[var(--text-tertiary)]">
          {error ?? (shown ? "The board walk may start this Todo" : "The board walk never starts this Todo")}
        </span>
      </span>
      <ToggleSwitch checked={shown} onChange={toggle} ariaLabel="Auto-dispatch this Todo" />
    </div>
  )
}
