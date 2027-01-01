/* The words the Memory page uses for what the API answers in codes and numbers. */
import type { MemoryEntryWire, MemoryStoreRole, MemoryStoreWire, MemoryWho } from "@/lib/memory-api"
import type { StrengthBand } from "./filters"

export interface StrengthWords {
  band: StrengthBand
  word: string
  /** How many of the three bars are filled. The word says the same thing: the bars only repeat it. */
  bars: 1 | 2 | 3
  hint: string
  /** What the details say of an entry in this band. */
  say: string
}

export const STRENGTH: readonly (StrengthWords & { min: number })[] = [
  { band: "strong", min: 0.5, word: "Strong", bars: 3, hint: "Used or changed recently", say: "Used or changed recently." },
  { band: "fading", min: 0.15, word: "Fading", bars: 2, hint: "Not used for a while", say: "Not used for a while. It is archived if this goes on." },
  { band: "nearly", min: 0, word: "Nearly archived", bars: 1, hint: "Will be archived soon", say: "It will be archived soon unless an agent uses it, or you edit or pin it." },
]

/** The number is never shown: only which part of its fading an entry is in. */
export const strengthWords = (strength: number): StrengthWords => STRENGTH.find((band) => strength >= band.min) ?? STRENGTH.at(-1)!

export const KIND_WORD: Record<MemoryEntryWire["kind"], string> = { fact: "Fact", log: "Log" }

/** A writer with no id of its own answers its kind as its name, which reads as a word rather than a name. */
const UNNAMED: Record<string, string> = { session: "A session", import: "Imported", gateway: "Hundredfold", system: "Hundredfold", agent: "An agent" }

/** The ids that stand for somebody the viewer is not told of. No filter matches them. */
const MASKED = new Set(["member", "agent", "system"])

export const isMasked = (id: string | null): boolean => id !== null && MASKED.has(id)

/** What a writer the address names is called while nothing loaded says. */
export const unseenWriter = (id: string): string => (id === "@operator" ? "Operator" : "Another writer")

export const whoName = (who: MemoryWho): string => (who.name === who.kind ? UNNAMED[who.kind] ?? who.name : who.name)

/** "9 Dec", with the year once it is not this one. */
export function shortDate(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })
}

const ARCHIVED_WHY: Record<string, string> = {
  faded: "faded, not used", person: "by a person", session: "by an agent", import: "when it was imported",
}

export function archivedWords(entry: Pick<MemoryEntryWire, "archivedAt" | "archivedReason">, now?: Date): string {
  const why = entry.archivedReason ? ARCHIVED_WHY[entry.archivedReason] : undefined
  return `Archived ${shortDate(entry.archivedAt!, now)}${why ? `, ${why}` : ""}`
}

export const ROLE_WORD: Record<MemoryStoreRole, string> = { operator: "", owner: "Owner", collaborator: "Collaborator", viewer: "Viewer" }

/** A store takes a new entry from whoever may write to it, unless its department is archived. */
export const takesEntries = (store: MemoryStoreWire): boolean => store.role !== "viewer" && !store.closed

export const entriesWords = (count: number): string => `${count.toLocaleString("en-GB")} ${count === 1 ? "entry" : "entries"}`
