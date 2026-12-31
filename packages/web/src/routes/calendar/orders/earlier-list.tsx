import { useRef, useState } from "react"
import type { OrderEnd } from "@/lib/orders"
import { PickerNote, PickerRow } from "@/routes/todos/pickers/picker-shell"
import { OrderEndName } from "./order-end"
import { useOrderSearch } from "./use-order-search"

const SHOWN = 8

const rowText = (end: OrderEnd): string => (end.type === "todo" ? `${end.id} ${end.title}` : end.title).toLowerCase()

function emptyNote(needle: string, pending: boolean): string {
  if (needle.length < 2) return "Type a word of a Todo's title or ID."
  return pending ? "Searching…" : "Nothing matches."
}

/**
 * Choosing the earlier one, inside a picker: the repeats on offer, which are listed at once, and the Todos found by what is
 * typed. On a phone the box is not focused, so the keyboard does not cover the list before anything was asked of it.
 */
export function EarlierList({ repeats, exclude, sheet, onPick }: {
  /** The repeats that can be named; none for a Todo, which cannot come after a whole repeat. */
  repeats: readonly OrderEnd[]
  exclude: ReadonlySet<string>
  sheet: boolean
  onPick: (end: OrderEnd) => void
}) {
  const [query, setQuery] = useState("")
  const { results, failed, pending } = useOrderSearch(query)
  const list = useRef<HTMLDivElement>(null)
  const needle = query.trim().toLowerCase()
  const offered = (ends: readonly OrderEnd[]) => ends.filter((end) => !exclude.has(end.id))
  const shown = [...offered(repeats.filter((end) => rowText(end).includes(needle))), ...offered(results).slice(0, SHOWN)]
  const label = repeats.length > 0 ? "Search repeats and Todos" : "Search Todos"
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && needle && shown[0]) {
      event.preventDefault()
      onPick(shown[0])
    }
    if (event.key === "ArrowDown") {
      event.preventDefault()
      list.current?.querySelector<HTMLElement>("[data-picker-row]")?.focus()
    }
  }
  return (
    <>
      <input
        autoFocus={!sheet}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={`${label}…`}
        aria-label={label}
        data-testid="order-search"
        className="my-1 w-full rounded-full bg-[var(--fill-quaternary)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)] focus-visible:bg-[var(--fill-tertiary)] pointer-coarse:py-2.5 pointer-coarse:text-[16px]"
      />
      <div ref={list} className="max-h-[216px] overflow-y-auto">
        {shown.map((end) => (
          <PickerRow key={end.id} sheet={sheet} testId={`order-result-${end.id}`} label={<OrderEndName end={end} />} onSelect={() => onPick(end)} />
        ))}
      </div>
      {failed && <PickerNote>Couldn&apos;t search Todos. Try again.</PickerNote>}
      {shown.length === 0 && !failed && <PickerNote>{emptyNote(needle, pending)}</PickerNote>}
    </>
  )
}
