/* A line of Activity, or of an entry's history, in words. Pure. */
import type { MemoryActivityAction, MemoryLineWire } from "@/lib/memory-api"
import { KIND_WORD, whoName } from "./labels"

/** What the Activity filter calls each action. */
export const ACTION_WORD: Record<MemoryActivityAction, string> = {
  write: "Wrote", deposit: "Filed", edit: "Edited", move: "Moved", archive: "Archived", restore: "Restored", pin: "Pinned",
  unpin: "Unpinned", adopt: "Brought in", delete: "Deleted", refused: "Refused",
}

/** A store's name by its id, or "another store" for one the viewer is not told of. */
export type NameStore = (id: string | null) => string

/** What the gateway names a store the viewer may not know. */
const UNTOLD = "another store"

/** While the stores are not read nobody can say which the viewer is told of, so a store is just "a store". */
export const storeNamer = (stores: readonly { id: string; name: string }[], unread: "loading" | "failed" | null = null): NameStore =>
  (id) => stores.find((store) => store.id === id)?.name ?? (unread && id !== UNTOLD ? "a store" : UNTOLD)

export const actorName = (line: MemoryLineWire): string => (line.actor ? whoName(line.actor) : "Someone")

export const clockTime = (iso: string): string => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })

export interface LineChange {
  before: string
  after: string
}

export const textChange = ({ detail }: MemoryLineWire): LineChange | null =>
  typeof detail?.before === "string" && typeof detail.after === "string" && detail.before !== detail.after
    ? { before: detail.before, after: detail.after }
    : null

/** How many of the two lists' first words are the same. */
function shared(one: readonly string[], other: readonly string[]): number {
  let count = 0
  while (count < one.length && count < other.length && one[count] === other[count]) count += 1
  return count
}

/**
 * The two texts cut down to where they differ, with `around` words either side so the change can be placed. A long entry
 * with one figure changed would otherwise read as the same text twice.
 */
export function excerpt({ before, after }: LineChange, around: number): LineChange {
  // Split keeping the gaps, so that what is shown is spaced as it was written.
  const one = before.split(/(\s+)/)
  const other = after.split(/(\s+)/)
  const head = shared(one, other)
  const tail = Math.min(shared([...one].reverse(), [...other].reverse()), Math.min(one.length, other.length) - head)
  const from = Math.max(0, head - around * 2)
  const cut = (words: readonly string[]) => {
    const to = words.length - Math.max(0, tail - around * 2)
    return `${from > 0 ? "… " : ""}${words.slice(from, to).join("").trim()}${to < words.length ? " …" : ""}`
  }
  return { before: cut(one), after: cut(other) }
}

function kindChange({ detail }: MemoryLineWire): string {
  const kind = detail?.kind
  if (!kind || typeof kind === "string") return ""
  return ` from a ${KIND_WORD[kind.before].toLowerCase()} to a ${KIND_WORD[kind.after].toLowerCase()}`
}

type Words = (line: MemoryLineWire, name: NameStore) => string

/** `direction` is "in" where the viewer is told of the store it went to and not of the one it left. */
const moved = (what: string): Words => (line, name) => line.detail?.direction === "in"
  ? `moved ${what} to ${name(line.store)} from ${name(line.target)}`
  : `moved ${what} from ${name(line.store)} to ${name(line.target)}`

const HISTORY: Record<MemoryActivityAction, Words> = {
  write: (line, name) => `wrote it in ${name(line.store)}`,
  deposit: (line, name) => `filed it in ${name(line.store)}`,
  edit: (line) => (textChange(line) || !kindChange(line) ? "edited the text" : `changed it${kindChange(line)}`),
  move: moved("it"),
  archive: () => "archived it",
  restore: () => "restored it",
  pin: () => "pinned it",
  unpin: () => "unpinned it",
  adopt: (line, name) => `brought it into ${name(line.store)}`,
  delete: () => "deleted it for good",
  refused: () => "was refused",
}

/** What was done, as it reads after a name in an entry's history. */
export const historyWords = (line: MemoryLineWire, name: NameStore): string => HISTORY[line.action](line, name)

/** What a refused request was after. */
const TRIED: Record<string, string> = {
  write: "write to", recall: "recall from", read: "read an entry", edit: "edit an entry", archive: "archive an entry",
  restore: "restore an entry", pin: "pin an entry", move: "move an entry", delete: "delete an entry", list: "list",
}

function refusedWords(line: MemoryLineWire, name: NameStore): string {
  const kind = typeof line.detail?.kind === "string" ? line.detail.kind : ""
  const tried = TRIED[kind] ?? "use memory"
  if (kind !== "write" && kind !== "recall" && kind !== "list") return `tried to ${tried}`
  return `tried to ${tried} ${line.target ? name(line.target) : "a store"}`
}

const ACTIVITY: Record<MemoryActivityAction, Words> = {
  write: (line, name) => `wrote an entry in ${name(line.store)}`,
  deposit: (line, name) => `filed an entry in ${name(line.store)}`,
  edit: (line, name) => `edited an entry in ${name(line.store)}`,
  move: moved("an entry"),
  archive: (line, name) => `archived an entry in ${name(line.store)}`,
  restore: (line, name) => `restored an entry in ${name(line.store)}`,
  pin: (line, name) => `pinned an entry in ${name(line.store)}`,
  unpin: (line, name) => `unpinned an entry in ${name(line.store)}`,
  adopt: (line, name) => `brought an entry into ${name(line.store)}`,
  delete: (line, name) => `deleted an entry in ${name(line.store)} for good`,
  refused: refusedWords,
}

/** What happened, as it reads after a name in Activity. */
export const activityWords = (line: MemoryLineWire, name: NameStore): string => ACTIVITY[line.action](line, name)

const CHOSEN: Record<string, (store: string) => string> = {
  mark: (store) => `${store} was chosen because the session had read it.`,
  scope: (store) => `${store} was chosen by the agent's department.`,
  todo: (store) => `${store} was chosen by the Todo's board.`,
  employee: (store) => `${store} was chosen by the agent's department.`,
  default: (store) => `${store} was chosen because nothing else applied.`,
}

const REFUSED_WHY: Record<string, string> = {
  store_not_available: "That store was not available to them.",
  private_mark: "Their session had read a private store, so it may save only there.",
  not_allowed: "They may not do that to it.",
  not_found: "There was no such entry for them.",
  store_closed: "That store takes no new entries.",
}

function changed(line: MemoryLineWire): string {
  const change = textChange(line)
  if (!change) return ""
  const { before, after } = excerpt(change, 2)
  return `“${clip(before)}” became “${clip(after)}”.`
}

const WHY: Partial<Record<MemoryActivityAction, Words>> = {
  refused: (line) => REFUSED_WHY[line.rule ?? ""] ?? "",
  write: (line, name) => CHOSEN[line.rule ?? ""]?.(name(line.store)) ?? "",
  archive: (line) => (line.rule === "faded" ? "Faded: no agent had used it for a long time." : ""),
  edit: changed,
}

/** The second line of an Activity row, where there is one. */
export const activityWhy = (line: MemoryLineWire, name: NameStore): string => {
  const why = WHY[line.action]?.(line, name) ?? ""
  // A store's name can start the sentence, and "a store" has no capital of its own.
  return why.charAt(0).toUpperCase() + why.slice(1)
}

const CLIP = 120

const clip = (text: string): string => (text.length > CLIP ? `${text.slice(0, CLIP).trimEnd()}…` : text)

/** "Today", "Yesterday", else "9 Dec", with the year once it is not this one. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  const days = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const ago = Math.round((days(now) - days(at)) / 86_400_000)
  if (ago === 0) return "Today"
  if (ago === 1) return "Yesterday"
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })
}

/** Lines, newest first, under the days they happened on. */
export function byDay(lines: readonly MemoryLineWire[], now: Date = new Date()): { day: string; lines: MemoryLineWire[] }[] {
  const days: { day: string; lines: MemoryLineWire[] }[] = []
  for (const line of lines) {
    const day = dayLabel(line.at, now)
    if (days.at(-1)?.day === day) days.at(-1)!.lines.push(line)
    else days.push({ day, lines: [line] })
  }
  return days
}
