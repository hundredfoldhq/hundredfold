// The one list by keyboard: up and down between what can be pressed, right and left to open and fold, as a tree is walked.
// Tab and Enter are the browser's own.
import type { KeyboardEvent } from "react"

const STOPS = "[data-note-shelves] :is(a[data-note-row], button[aria-expanded])"

/** The folder, or the agents' shelf, this row or folder is filed in. */
function holderOf(stop: HTMLElement): HTMLElement | null {
  const folder = stop.closest("li")?.parentElement?.closest("li")?.querySelector<HTMLElement>(":scope > button[aria-expanded]")
  const shelf = stop.closest("section")?.querySelector<HTMLElement>(":scope > h3 > button[aria-expanded]")
  return folder ?? (shelf === stop ? null : shelf ?? null)
}

type Move = (stops: HTMLElement[], at: number) => HTMLElement

/** Where each key puts the focus. */
const MOVES: Record<string, Move | undefined> = {
  ArrowDown: (stops, at) => stops[at + 1] ?? stops[at]!,
  ArrowUp: (stops, at) => stops[at - 1] ?? stops[at]!,
  Home: (stops) => stops[0]!,
  End: (stops) => stops[stops.length - 1]!,
  // Right on a closed folder and left on an open one press it, and stay on it.
  ArrowRight: (stops, at) => {
    const stop = stops[at]!
    const open = stop.getAttribute("aria-expanded")
    if (open === "false") stop.click()
    return open === "true" ? stops[at + 1] ?? stop : stop
  },
  ArrowLeft: (stops, at) => {
    const stop = stops[at]!
    if (stop.getAttribute("aria-expanded") !== "true") return holderOf(stop) ?? stop
    stop.click()
    return stop
  },
}

/** On the element holding the search and the list: down from the search goes into the list. */
export function walkNoteList(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(STOPS)]
  const target = event.target as HTMLElement
  const at = stops.indexOf(target)
  const fromSearch = event.key === "ArrowDown" && target.matches("input[type=search]")
  const next = at >= 0 ? MOVES[event.key]?.(stops, at) : fromSearch ? stops[0] : undefined
  if (!next) return
  event.preventDefault()
  next.focus()
}
