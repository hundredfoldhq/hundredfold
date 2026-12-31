// What the reader chose in the Notes list. The filter and the open folder are shared by the sidebar, its New button and
// the overview, and last as long as the app is open. What is folded or opened is remembered on the device.
import { useSyncExternalStore } from "react"
import type { NoteFilter } from "./shelf-list"

interface Choice {
  filter: NoteFilter
  /** The agents' folder a new agent note goes in, "" at the top. */
  folder: string
}

let choice: Choice = { filter: "all", folder: "" }
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function chooseNotes(next: Partial<Choice>): void {
  choice = { ...choice, ...next }
  for (const listener of listeners) listener()
}

/** A folder opened is where New goes. Closing the one that holds that choice steps it out; closing another leaves it. */
export function chooseFolder(path: string, open: boolean): void {
  if (open) return chooseNotes({ folder: path })
  if (choice.folder === path || choice.folder.startsWith(`${path}/`)) chooseNotes({ folder: path.split("/").slice(0, -1).join("/") })
}

/** A board member does not get agents' notes (FR-018), so theirs is never the Agents filter. */
export function useNoteChoice(member: boolean): Choice {
  const chosen = useSyncExternalStore(subscribe, () => choice)
  return member && chosen.filter === "agents" ? { ...chosen, filter: "all" } : chosen
}

const FOLDS_KEY = "hundredfold:notes-folds:v1"

/** By shelf or folder, whether it was left open. Holds folder names, and never a note's title or text. */
export function loadFolds(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? "{}")
    if (!value || typeof value !== "object" || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"))
  } catch {
    return {}
  }
}

export function saveFolds(folds: Record<string, boolean>): void {
  try { localStorage.setItem(FOLDS_KEY, JSON.stringify(folds)) } catch { /* unavailable: kept until the app closes */ }
}
