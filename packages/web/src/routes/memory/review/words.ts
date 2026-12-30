/* What a decision asks of the API, and the words for what came of it. */
import type { MemorySuggestionWire, ReviewDecision, SuggestionKind } from "@/lib/memory-api"

/** "Keep here" is a rejection that is said as what it does. */
export type Verb = "accept" | "change" | "reject" | "keep"

/** One request takes no more. */
export const MAX_DECISIONS = 5000

export const KIND_LABEL: Record<SuggestionKind, string> = { move: "Move", personal: "Looks personal", duplicate: "Duplicate" }

export const SOURCE_LABEL: Record<MemorySuggestionWire["source"], string> = { check: "Gateway check", import: "Import", api: "Suggested through the API" }

export interface Skipped {
  /** Accepting what names no store. */
  noStore: number
  /** Changing the destination of what has none. */
  duplicate: number
  /** Changing to the store the entry is in. */
  there: number
  /** Left out when it came to be sent: its store is no longer the viewer's to read. */
  lost: number
}

export interface Plan {
  verb: Verb
  target?: string
  decisions: ReviewDecision[]
  /** The suggestions those decide, in the same order. */
  sent: MemorySuggestionWire[]
  skipped: Skipped
  /** Every suggestion it was asked of, decided or skipped. */
  of: string[]
}

const skips = (verb: Verb, row: MemorySuggestionWire, target?: string): keyof Skipped | null => {
  if (verb === "accept") return row.kind !== "duplicate" && row.target === null ? "noStore" : null
  if (verb !== "change") return null
  if (row.kind === "duplicate") return "duplicate"
  return row.entry.store === target ? "there" : null
}

export function plan(verb: Verb, rows: readonly MemorySuggestionWire[], target?: string): Plan {
  const made: Plan = { verb, target, decisions: [], sent: [], skipped: { noStore: 0, duplicate: 0, there: 0, lost: 0 }, of: rows.map((row) => row.id) }
  for (const row of rows) {
    const skip = skips(verb, row, target)
    if (skip) {
      made.skipped[skip] += 1
      continue
    }
    const decision = verb === "keep" ? "reject" : verb
    made.decisions.push({ id: row.id, decision, ...(decision === "change" ? { target } : {}) })
    made.sent.push(row)
  }
  return made
}

/** The rows of a plan that would move to another store, and where each would go. */
export function moves({ verb, target, sent }: Plan): Array<{ row: MemorySuggestionWire; to: string }> {
  if (verb !== "accept" && verb !== "change") return []
  return sent.flatMap((row) => {
    const to = target ?? row.target
    return row.kind !== "duplicate" && to ? [{ row, to }] : []
  })
}

/** Those of them that would move out of a private store. */
export const leavingPrivate = (made: Plan) => moves(made).filter(({ row }) => row.entry.private)

/** `of` says which entries are counted, where that is not plain from what is around the line. */
export const pinnedCount = (pinned: number, of = ""): string =>
  (pinned === 1 ? `1 ${of}is pinned: moving it takes its pin off.` : `${pinned.toLocaleString("en-GB")} ${of}are pinned: moving them takes their pins off.`)

/**
 * What to say before these rows are moved, where any of them is pinned: a pin does not travel. `among` is how many
 * entries the line stands beside: with more than one, "it" alone would not say which.
 */
export function pinWords(rows: readonly MemorySuggestionWire[], among = rows.length): string | null {
  const pinned = rows.filter((row) => row.entry.pinned).length
  if (pinned === 0) return null
  return among === 1 ? "Moving it takes its pin off." : pinnedCount(pinned)
}

export const skippedCount = ({ noStore, duplicate, there, lost }: Skipped): number => noStore + duplicate + there + lost

const DONE: Record<Verb, string> = { accept: "accepted", change: "moved", reject: "rejected", keep: "kept where it is" }
const NOT: Record<Verb, string> = { accept: "Not accepted", change: "Not moved", reject: "Not rejected", keep: "Not kept" }

/** One code for every cause of `stale`, so its words name none. */
const REASON: Record<string, string> = {
  stale: "there was nothing left to decide.",
  not_allowed: "you can read this entry but not change it.",
  no_target: "no store is suggested. Choose one, or keep it here.",
  store_not_available: "that store is not one you can add to.",
  store_closed: "that store takes no new entries.",
  confirm_move: "its store became private meanwhile. Decide again to see who would read it.",
  bad_request: "that cannot be done to this suggestion.",
}

/** What is said beside the row of a decision that was not made. */
export const missWords = (verb: Verb, code: string): string => `${NOT[verb]}: ${REASON[code] ?? "the gateway refused it."}`

export interface Tally {
  verb: Verb
  done: number
  missed: number
  skipped: Skipped
  /** The store a change went to, by name. */
  target?: string
}

const capital = (words: string): string => `${words[0]!.toUpperCase()}${words.slice(1)}`
const many = (count: number): string => count.toLocaleString("en-GB")

function doneWords({ verb, target }: Tally): string {
  return verb === "change" && target ? `moved to ${target}` : DONE[verb]
}

/** The first words of what came of it. */
export function headline(tally: Tally): string {
  const { verb, done, missed } = tally
  const skipped = skippedCount(tally.skipped)
  // One decision is said without a count.
  if (done + missed + skipped === 1 && !skipped) return done ? `${capital(doneWords(tally))}.` : `${NOT[verb]}.`
  const parts = [`${many(done)} ${doneWords(tally)}`]
  if (skipped) parts.push(`${many(skipped)} skipped`)
  if (missed) parts.push(`${many(missed)} not`)
  return `${parts.join(", ")}.`
}

const one = (count: number, single: string, several: string): string | null => (count === 0 ? null : count === 1 ? single : several)

/** What there is to do about the ones that were not decided. */
export function detail({ verb, missed, skipped, target }: Tally): string {
  const { noStore, duplicate, there, lost } = skipped
  const not = NOT[verb].toLowerCase()
  return [
    one(noStore, "The one skipped has no suggested store. Choose one, or keep it here.", `${many(noStore)} have no suggested store. Choose one for each, or keep them here.`),
    one(duplicate, "A duplicate was skipped: it has no destination.", `${many(duplicate)} duplicates were skipped: they have no destination.`),
    one(there, `One was in ${target ?? "that store"} already.`, `${many(there)} were in ${target ?? "that store"} already.`),
    one(lost, "One is in a store you can no longer read, and was not decided.", `${many(lost)} are in stores you can no longer read, and were not decided.`),
    one(missed, `The one ${not} is marked below.`, `The ${many(missed)} ${not} are marked below.`),
  ].filter(Boolean).join(" ")
}
