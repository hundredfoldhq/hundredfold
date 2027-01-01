/** Takes a change back, by its records (`changes.ts`), and lets what that wrote into the note as one write. */
import type * as Y from "yjs"
import { UndoTooLarge } from "./change-cost.js"
import { undoChange, type Copied } from "./changes.js"
import type { ChangeRecord, Left, Snap, Span, Step } from "./change-types.js"
import type { Log, NoteDoc } from "./helper-note.js"
import type { Refusal } from "./live-types.js"
import { unpack } from "./record-codec.js"

export interface Undone {
  made: Uint8Array[]
  /** What each record's undo did, in the order they were made. */
  records: ChangeRecord[]
  left: Left[]
  /** Everything was put back as it was. */
  exact: boolean
}

interface Records {
  target: readonly Uint8Array[]
  later: readonly Uint8Array[]
  earlier: readonly Uint8Array[]
}

/** What a record did, where that is one thing that several records can be taken back for together. */
function sortOf({ steps, copies, replaced, returned, gone, carried, stated }: ChangeRecord): "into" | "out" | undefined {
  if (copies.length || replaced.length || returned.was.length || gone?.length || carried?.length || stated) return undefined
  const more = steps.some((step) => step.removed.length || step.moves.length || step.values.length || step.marks.length)
  const out = steps.some((step) => step.cuts.length)
  const into = steps.some((step) => step.puts.length || step.added.length)
  return more || out === into ? undefined : out ? "out" : "into"
}

/**
 * How much one change may still be once its records are put together, so that taking it back, and that back again, is
 * over in the time the helper has: no more than `records` of them, and no more than `reads` of them times the blocks of
 * the note.
 */
export const MOST_TOGETHER = { records: 600, reads: 150_000 }

/** How much one record may hold that was made of several, far under what may be taken back at once. */
const TOGETHER = { into: 2_000, out: 500 }

const length = (spans: readonly Span[]): number => spans.reduce((sum, [, , one]) => sum + one, 0)

const holds = ({ steps }: ChangeRecord): number =>
  steps.reduce((sum, { added, cuts, puts }) => sum + added.length + cuts.length + length(puts), 0)

const key = (client: number, clock: number): string => `${client} ${clock}`

/** Every character, and entry, a block was added with. */
function within(snap: Snap, found: Set<string>): void {
  if (snap.kind === "map") {
    for (const [, one] of snap.entries) within(one, found)
  } else if (snap.kind !== "json") {
    for (const [client, clock, items] of snap.runs) {
      for (let i = 0; i < items.length; i++) {
        found.add(key(client, clock + i))
        const one = items[i]!
        if (typeof one !== "string") within(one, found)
      }
    }
  }
}

/** The characters `steps` put in, but for those a block came with: erasing one of these leaves nothing to take back. */
function typedIn(steps: readonly Step[]): Set<string> {
  const typed = new Set<string>()
  for (const { puts } of steps) {
    for (const [client, clock, length] of puts) for (let i = 0; i < length; i++) typed.add(key(client, clock + i))
  }
  const came = new Set<string>()
  for (const { added } of steps) for (const { snap } of added) within(snap, came)
  for (const one of came) typed.delete(one)
  return typed
}

function withoutIds(spans: readonly Span[], gone: ReadonlySet<string>): Span[] {
  const left: Span[] = []
  for (const [client, clock, length] of spans) {
    for (let i = 0; i < length; i++) {
      if (gone.has(key(client, clock + i))) continue
      const last = left.at(-1)
      if (last && last[0] === client && last[1] + last[2] === clock + i) last[2]++
      else left.push([client, clock + i, 1])
    }
  }
  return left
}

interface Group {
  sort: "into" | "out" | undefined
  size: number
  record: ChangeRecord
  /** Its record is one made here, whose steps may be added to. */
  made?: true
  /** The step of it made here too, whose list of what was put in may be altered. */
  typing?: Step
  /** The characters it typed that are still there, once that has been asked. */
  typed?: Set<string>
}

/** The characters a record took out of texts, or nothing where it took out anything else. */
function charactersOut({ steps }: ChangeRecord): string[] | undefined {
  const gone: string[] = []
  for (const { cuts } of steps) {
    for (const { kind, runs } of cuts) {
      if (kind !== "text") return undefined
      for (const [client, clock, items] of runs) {
        if (typeof items !== "string") return undefined
        for (let i = 0; i < items.length; i++) gone.push(key(client, clock + i))
      }
    }
  }
  return gone
}

const putsNothing = ({ added, puts, elements }: Step): boolean => !added.length && !puts.length && !elements.length

const onlyPuts = ({ added, cuts, puts, elements }: Step): boolean =>
  puts.length > 0 && !added.length && !cuts.length && !elements.length

/**
 * Adds to `steps`. One that only typed goes into the one before where that did too: each step is looked up in its text
 * by itself, and taking typing back is deleting it, in any order.
 */
function append(group: Group, steps: Step[], more: readonly Step[]): void {
  for (const step of more) {
    const last = steps.at(-1)
    if (!last || last.oneAction !== step.oneAction || !onlyPuts(last) || !onlyPuts(step)) {
      steps.push(step)
      continue
    }
    if (last !== group.typing) steps[steps.length - 1] = group.typing = { ...last, puts: [...last.puts] }
    for (const [client, clock, count] of step.puts) {
      const into = group.typing!.puts
      const end = into.at(-1)!
      if (end[0] === client && end[1] + end[2] === clock) into[into.length - 1] = [client, end[1], end[2] + count]
      else into.push([client, clock, count])
    }
  }
}

/** The group's record as one made here, which may then be altered. */
function ownSteps(group: Group): Step[] {
  if (!group.made) {
    const { steps, returned } = group.record
    // Without what was there before: taken back by the rules, which for these ends the same.
    group.record = { version: 1, steps: [], copies: [], replaced: [], returned }
    append(group, group.record.steps, steps)
    group.made = true
  }
  return group.record.steps
}

/** Takes `taken` out of `spans`, from the last back, and answers with how many of them were there. */
function takeOut(spans: Span[], taken: ReadonlySet<string>): number {
  let found = 0
  for (let i = spans.length - 1; i >= 0 && found < taken.size; i--) {
    const left = withoutIds([spans[i]], taken)
    const gone = spans[i][2] - length(left)
    if (!gone) continue
    found += gone
    spans.splice(i, 1, ...left)
  }
  return found
}

/** Where `record` only erased characters that `group` typed, takes them out of what the group put in, and says so. */
function erased(group: Group, record: ChangeRecord): boolean {
  const gone = charactersOut(record)
  if (!gone) return false
  const typed = (group.typed ??= typedIn(group.record.steps))
  if (!gone.every((one) => typed.has(one))) return false
  const taken = new Set(gone)
  const steps = ownSteps(group)
  group.size -= taken.size
  // From the last step back: what is erased was most often typed just before.
  for (let i = steps.length - 1, left = taken.size; left; i--) {
    if (!steps[i].puts.length) continue
    if (steps[i] !== group.typing) steps[i] = { ...steps[i], puts: [...steps[i].puts] }
    left -= takeOut(steps[i].puts, taken)
    if (putsNothing(steps[i])) steps.splice(i, 1)
  }
  for (const one of taken) typed.delete(one)
  return true
}

/** Adds what `record` did to the group, which is of the same sort. */
function add(group: Group, record: ChangeRecord, size: number): void {
  append(group, ownSteps(group), record.steps)
  group.size += size
  if (group.typed) for (const one of typedIn(record.steps)) group.typed.add(one)
}

/**
 * `records`, the newest first, with those next to each other that only put characters or blocks in, or only took
 * characters out, as one record with the steps of all of them, and without what was typed and then erased again among
 * them. That is taken back as they are one by one, and each one read by itself would read the whole note.
 */
export function together(records: readonly ChangeRecord[]): ChangeRecord[] {
  const groups: Group[] = []
  for (const record of [...records].reverse()) {
    const [sort, size, last] = [sortOf(record), holds(record), groups.at(-1)]
    if (sort === "out" && last?.sort === "into" && erased(last, record)) continue
    if (sort && last?.sort === sort && last.size + size <= TOGETHER[sort]) add(last, record, size)
    else groups.push({ sort, size, record })
  }
  // One that had all it typed erased again has nothing to be taken back.
  return groups.filter(({ sort, record }) => sort !== "into" || record.steps.length).map((one) => one.record).reverse()
}

/**
 * Those that say anything was copied, which is all that is read of a record made before the change. A long history has
 * many that say nothing, and each record taken back would go through them.
 */
export const thatCopied = <T extends Copied>(records: readonly T[]): T[] =>
  records.filter(({ copies, carried }) => copies.length || carried?.length)

const read = (records: readonly Uint8Array[]): ChangeRecord[] => records.flatMap((data) => unpack(data) ?? [])

/**
 * `target` is the change's records, the newest first: more than one where it was left by a stop as what its updates did,
 * some of them joined. `later` is every other record made since the first of them, and `earlier` the traces of those made before. A change
 * one of whose records cannot be read is not undone at all. Where the taking back itself gives up, the note has not been
 * touched: it is refused as `large`.
 */
export function undoRecords(
  doc: NoteDoc, { target, later, earlier }: Records, log: Log,
): Undone | { refused: Refusal } | { gap: true } {
  const written = read(target)
  if (written.length !== target.length) return { refused: "unreadable" }
  const own = together(written)
  const others = read(later)
  // One of these that cannot be read costs only knowing that words are in the note again.
  const before = thatCopied(read(earlier))
  // Without one of those, what became of the change's words cannot be known.
  if (others.length !== later.length) return { gap: true }
  const records: ChangeRecord[] = []
  const left = new Map<string, Left>()
  let exact = true
  const takeBack = (copy: Y.Doc): void => {
    const blocks = copy.getMap("blocks").size
    // A change that ended is one record, however large the note.
    const most = Math.max(1, Math.min(MOST_TOGETHER.records, Math.floor(MOST_TOGETHER.reads / blocks)))
    if (own.length > most) throw new UndoTooLarge("This change is too large to take back")
    own.forEach((record, i) => {
      // Those of the change made after this one are later too, and so is what was done in taking them back.
      const since = [...others, ...own.slice(0, i).reverse(), ...records]
      const undone = undoChange(copy, record, since, {}, before)
      records.push(undone.record)
      for (const one of undone.left) left.set(`${one.block} ${one.what}`, one)
      exact &&= undone.exact
    })
  }
  let gaveUp = false
  let admitted
  try {
    // Never refused for size: it takes back what the note was given.
    ;({ admitted } = doc.commit({ unbounded: true }, (copy) => {
      try {
        takeBack(copy)
      } catch (error) {
        gaveUp = true
        throw error
      }
    }, true))
  } catch (error) {
    // What was written was a copy.
    if (!gaveUp) throw error
    log(`A change could not be taken back: ${String(error)}`)
    return { refused: "large" }
  }
  if (!("made" in admitted)) return { refused: "refused" in admitted ? admitted.refused : "unreadable" }
  return { made: admitted.made, records, left: [...left.values()], exact }
}
