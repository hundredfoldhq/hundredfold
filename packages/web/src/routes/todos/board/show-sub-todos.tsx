import { useCallback, useState } from "react"
import { cn } from "@/lib/utils"

/* "Show sub-Todos": a view preference of the main board, not a filter. Off, the board lists root Todos and each card's
 * sub-Todos live in its tray; on, every sub-Todo at any depth is a card of its own, in the column its status names. It is
 * remembered per device (localStorage), the way the phone's Board | List choice is, and is not part of the URL's filters,
 * so clearing the filters never changes what kind of board this is. */

const SHOW_SUB_TODOS_KEY = "hundredfold-board-show-sub-todos"

export function loadShowSubTodos(): boolean {
  try {
    return localStorage.getItem(SHOW_SUB_TODOS_KEY) === "1"
  } catch {
    return false
  }
}

export function saveShowSubTodos(on: boolean): void {
  try {
    if (on) localStorage.setItem(SHOW_SUB_TODOS_KEY, "1")
    else localStorage.removeItem(SHOW_SUB_TODOS_KEY)
  } catch {
    /* a convenience, not state */
  }
}

/** The stored choice and its setter, which writes it through. */
export function useShowSubTodos(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(loadShowSubTodos)
  const choose = useCallback((next: boolean) => {
    setOn(next)
    saveShowSubTodos(next)
  }, [])
  return [on, choose]
}

/** The toolbar's switch. `compact` is the desktop filter row's chip, with a track that slides. The phone's is narrower, since the
 *  Filters button and the Board | List switch share its row: no track, the accent fill is the state, as it is on a set filter. */
export function ShowSubTodosToggle({ on, onChange, compact = false }: { on: boolean; onChange: (on: boolean) => void; compact?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Show sub-Todos"
      data-testid="show-sub-todos"
      onClick={() => onChange(!on)}
      className={cn(
        "focus-outline flex flex-none items-center gap-2 font-medium outline-none transition-colors",
        compact ? "h-[30px] rounded-[15px] px-3 text-[13px]" : "h-10 rounded-[20px] px-2.5 text-[length:var(--text-footnote)]",
        on
          ? "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]"
          : "bg-[var(--fill-tertiary)] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]",
      )}
    >
      {compact && (
        <span
          aria-hidden
          className={cn("relative h-3.5 w-6 flex-none rounded-full transition-colors", on ? "bg-[var(--accent)]" : "bg-[var(--fill-primary)]")}
        >
          <span className={cn("absolute top-0.5 size-2.5 rounded-full bg-white transition-all", on ? "left-[12px]" : "left-0.5")} />
        </span>
      )}
      {compact ? "Show sub-Todos" : "Sub-Todos"}
    </button>
  )
}
