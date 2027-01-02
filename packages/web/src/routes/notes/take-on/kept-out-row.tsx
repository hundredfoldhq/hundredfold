// The quiet row at the top of Notes while something is kept out, and the menu that keeps the list within reach once the
// row is dismissed. Dismissed, the row comes back only when another job or hook is kept out.
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MoreHorizontal, X } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { TAKE_ON_PATH } from "./address"
import { useHasOwnNote, useKeptOut, type JobOrHook } from "./api"
import { countLine, TITLE } from "./words"

const DISMISSED_KEY = "hundredfold:notes-kept-out-dismissed:v1"

const keyOf = (item: JobOrHook): string => `${item.kind}/${item.ref}`

/** The jobs and hooks the row was dismissed over: their ids, and nothing they say. */
function loadDismissed(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]")
    return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []
  } catch {
    return []
  }
}

function saveDismissed(keys: string[]): void {
  try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(keys)) } catch { /* unavailable: kept until the app closes */ }
}

function useDismissed(items: JobOrHook[] | null | undefined) {
  const [dismissed, setDismissed] = useState(loadDismissed)
  const dismiss = (keys: string[]) => {
    saveDismissed(keys)
    setDismissed(keys)
  }
  useEffect(() => {
    if (!items) return
    // One no longer kept out is forgotten, so that it counts as another if it is kept out again.
    const keys = new Set(items.map(keyOf))
    const held = loadDismissed()
    const still = held.filter((key) => keys.has(key))
    if (still.length < held.length) dismiss(still)
  }, [items])
  return { dismissed, dismiss }
}

export function KeptOutRow({ className }: { className?: string }) {
  const { data } = useKeptOut()
  const { dismissed, dismiss } = useDismissed(data)
  const own = useHasOwnNote()
  if (!own || !data?.some((item) => !dismissed.includes(keyOf(item)))) return null
  return (
    <div role="status" data-kept-out className={cn("flex items-center gap-2 rounded-[var(--radius-lg)] bg-surface-secondary py-1 pl-4 pr-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]", className)}>
      <p className="m-0 min-w-0 flex-1 text-pretty py-2">
        {countLine(data)}{" "}
        <Link to={TAKE_ON_PATH} className="focus-outline rounded-[var(--radius-sm)] font-[var(--weight-medium)] text-[var(--accent)]">Review</Link>
      </p>
      <Button variant="ghost" size="icon-lg" aria-label="Dismiss" onClick={() => dismiss(data.map(keyOf))} className="shrink-0 text-[var(--text-tertiary)]">
        <X size={14} aria-hidden />
      </Button>
    </div>
  )
}

export function KeptOutMenu({ className }: { className?: string }) {
  const { data } = useKeptOut()
  const own = useHasOwnNote()
  const navigate = useNavigate()
  if (!own || !data?.length) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-lg" aria-label="Notes menu" className={cn("shrink-0 text-[var(--text-tertiary)]", className)}>
          <MoreHorizontal size={18} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="min-h-11" onClick={() => { void navigate(TAKE_ON_PATH) }}>{TITLE}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
