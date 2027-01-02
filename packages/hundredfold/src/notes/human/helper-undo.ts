/** Takes a change back, by its records (`changes.ts`), and lets what that wrote into the note as one write. */
import type * as Y from "yjs"
import { UndoTooLarge } from "./change-cost.js"
import { undoChange, type Copied } from "./changes.js"
import type { ChangeRecord, Left, Run, Snap, Span, Step } from "./change-types.js"
import type { Log, NoteDoc } from "./helper-note.js"
import { IdRanges } from "./id-ranges.js"
import { CPU_ALLOWANCE_MS } from "./helper-protocol.js"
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

/** Whether a record says more than what its steps put in or took out. */
const saysMore = ({ copies, replaced, returned, gone, carried, stated }: ChangeRecord): boolean =>
  [copies, replaced, returned.was, gone, carried].some((list) => list?.length) || !!stated

const didMore = ({ removed, moves, values, marks }: Step): boolean =>
  [removed, moves, values, marks].some((list) => list.length)

/** What a record did, where that is one thing that several records can be taken back for together. */
function sortOf(record: ChangeRecord): "into" | "out" | undefined {
  const { steps } = record
  if (saysMore(record) || steps.some(didMore)) return undefined
  const out = steps.some((step) => step.cuts.length)
  const into = steps.some((step) => step.puts.length || step.added.length)
  return out === into ? undefined : out ? "out" : "into"
}

/**
 * How much a change that a stop left may still be once its records are put together, so that taking it back, and that
 * back again, is over in the time the helper has: no more than `records` of them, and no more than `reads` of them times
 * the blocks of the note. What a record costs goes by more than the blocks, so taking back also gives up once it has had
 * `cpuMs` of that time, just short of where the helper would be ended for it.
 */
export const MOST_TOGETHER = { records: 600, reads: 150_000, cpuMs: (CPU_ALLOWANCE_MS * 9) / 10 }

/** How much one record may hold that was made of several, far under what may be taken back at once. */
const TOGETHER = { into: 2_000, out: 500 }

const length = (spans: readonly Span[]): number => spans.reduce((sum, [, , one]) => sum + one, 0)

const taken = (cuts: Step["cuts"]): number =>
  cuts.reduce((sum, { runs }) => runs.reduce((more, [, , items]) => more + items.length, sum), 0)

const holds = ({ steps }: ChangeRecord): number =>
  steps.reduce((sum, { added, cuts, puts }) => sum + added.length + taken(cuts) + length(puts), 0)

const key = (client: number, clock: number): string => `${client} ${clock}`

function addIds(found: Set<string>, client: number, clock: number, count: number): void {
  for (let i = 0; i < count; i++) found.add(key(client, clock + i))
}

/** Every character, and entry, a block was added with. */
function within(snap: Snap, found: Set<string>): void {
  if (snap.kind === "map") snap.entries.forEach(([, one]) => within(one, found))
  else if (snap.kind !== "json") snap.runs.forEach((run) => withinRun(run, found))
}

function withinRun([client, clock, items]: Run, found: Set<string>): void {
  addIds(found, client, clock, items.length)
  if (typeof items !== "string") items.forEach((one) => within(one, found))
}

/** The characters `steps` put in, but for those a block came with: erasing one of these leaves nothing to take back. */
function typedIn(steps: readonly Step[]): Set<string> {
  const typed = new Set<string>()
  for (const [client, clock, count] of steps.flatMap((step) => step.puts)) addIds(typed, client, clock, count)
  const came = new Set<string>()
  for (const { snap } of steps.flatMap((step) => step.added)) within(snap, came)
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

/**
 * The characters a record took out of texts, or nothing where it took out anything else, or anything in `copied`: that
 * has to be taken back even where it was typed and erased.
 */
function charactersOut({ steps }: ChangeRecord, copied: IdRanges): Set<string> | undefined {
  const cuts = steps.flatMap((step) => step.cuts)
  const runs = cuts.flatMap((cut) => cut.runs)
  const other = runs.some(([client, clock, items]) =>
    typeof items !== "string" || copied.within([client, clock], items.length).length > 0)
  if (other || cuts.some((cut) => cut.kind !== "text")) return undefined
  const gone = new Set<string>()
  for (const [client, clock, items] of runs) addIds(gone, client, clock, items.length)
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

/** The characters that were copied from. */
function copiedFrom(records: readonly Copied[]): IdRanges {
  const found = new IdRanges()
  for (const { copies, carried = [] } of records) {
    for (const [client, clock, , , count] of [...copies, ...carried]) found.add([client, clock], count)
  }
  return found
}

/**
 * Where `record` only erased characters that `group` typed and nobody has a copy of, takes them out of what the group
 * put in, and says so.
 */
function erased(group: Group, record: ChangeRecord, copied: IdRanges): boolean {
  const gone = charactersOut(record, copied)
  if (!gone) return false
  const typed = (group.typed ??= typedIn(group.record.steps))
  if (![...gone].every((one) => typed.has(one))) return false
  const steps = ownSteps(group)
  group.size -= gone.size
  // From the last step back: what is erased was most often typed just before.
  for (let i = steps.length - 1, left = gone.size; left; i--) {
    if (!steps[i].puts.length) continue
    if (steps[i] !== group.typing) steps[i] = { ...steps[i], puts: [...steps[i].puts] }
    left -= takeOut(steps[i].puts, gone)
    if (putsNothing(steps[i])) steps.splice(i, 1)
  }
  for (const one of gone) typed.delete(one)
  return true
}

/** Adds what `record` did to the group, which is of the same sort. */
function add(group: Group, record: ChangeRecord, size: number): void {
  append(group, ownSteps(group), record.steps)
  group.size += size
  if (group.typed) for (const one of typedIn(record.steps)) group.typed.add(one)
}

/** Adds `record` to the groups of those made before it. */
function join(groups: Group[], record: ChangeRecord, copied: IdRanges): void {
  const [sort, size, last] = [sortOf(record), holds(record), groups.at(-1)]
  if (sort === "out" && last?.sort === "into" && erased(last, record, copied)) return
  if (sort && last?.sort === sort && last.size + size <= TOGETHER[sort]) add(last, record, size)
  else groups.push({ sort, size, record })
}

/**
 * `records`, the newest first, with those next to each other that only put characters or blocks in, or only took
 * characters out, as one record with the steps of all of them, and without what was typed and then erased again among
 * them. That is taken back as they are one by one, and each one read by itself would read the whole note. `others` are
 * the records of others made since the first of them: a restore or an undo there may have copied what was erased.
 */
export function together(records: readonly ChangeRecord[], others: readonly Copied[] = []): ChangeRecord[] {
  // A change that ended is one record, and nothing that others did is gone through for it here.
  if (records.length < 2) return [...records]
  const groups: Group[] = []
  const copied = copiedFrom([...records, ...others])
  for (const record of [...records].reverse()) join(groups, record, copied)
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

interface Taken {
  records: ChangeRecord[]
  left: Map<string, Left>
  exact: boolean
}

interface ToTake {
  /** The change's records, put together, the newest first. */
  own: readonly ChangeRecord[]
  others: readonly ChangeRecord[]
  before: readonly Copied[]
  /** The processor time this undo has had, in milliseconds. */
  spent(): number
}

/** Takes the records back in `copy`, which is to be thrown away where this throws. */
function takeBack(copy: Y.Doc, { own, others, before, spent }: ToTake): Taken {
  // A change that ended is one record, however large the note. Those of an undo are not counted: what could be taken
  // back can be put again.
  const blocks = copy.getMap("blocks").size
  const most = Math.max(1, Math.min(MOST_TOGETHER.records, Math.floor(MOST_TOGETHER.reads / blocks)))
  if (own.length > most && !own.every((record) => record.stated)) {
    throw new UndoTooLarge("This change is too large to take back")
  }
  const taken: Taken = { records: [], left: new Map(), exact: true }
  own.forEach((record, i) => {
    if (i && spent() > MOST_TOGETHER.cpuMs) throw new UndoTooLarge("Taking this change back takes too long")
    // Those of the change made after this one are later too, and so is what was done in taking them back.
    const since = [...others, ...own.slice(0, i).reverse(), ...taken.records]
    const undone = undoChange(copy, record, since, {}, before)
    taken.records.push(undone.record)
    for (const one of undone.left) taken.left.set(`${one.block} ${one.what}`, one)
    taken.exact &&= undone.exact
  })
  return taken
}

/**
 * `target` is the change's records, the newest first: more than one where it was left by a stop as what its updates did,
 * or where it took such a change back. `later` is every other record made since the first of them, and `earlier` the
 * traces of those made before. A change one of whose records cannot be read is not undone at all. Where the taking back
 * itself gives up, the note has not been touched: it is refused as `large`.
 */
export function undoRecords(
  doc: NoteDoc, { target, later, earlier }: Records, log: Log,
): Undone | { refused: Refusal } | { gap: true } {
  const began = process.cpuUsage()
  const spent = (): number => {
    const { user, system } = process.cpuUsage(began)
    return (user + system) / 1000
  }
  const written = read(target)
  if (written.length !== target.length) return { refused: "unreadable" }
  const others = read(later)
  const own = together(written, others)
  // One of these that cannot be read costs only knowing that words are in the note again.
  const before = thatCopied(read(earlier))
  // Without one of those, what became of the change's words cannot be known.
  if (others.length !== later.length) return { gap: true }
  let taken: Taken | undefined
  let gaveUp = false
  let admitted
  try {
    // Never refused for size: it takes back what the note was given.
    ;({ admitted } = doc.commit({ unbounded: true }, (copy) => {
      try {
        taken = takeBack(copy, { own, others, before, spent })
      } catch (error) {
        gaveUp = true
        throw error
      }
    }, { apart: true }))
  } catch (error) {
    // What was written was a copy.
    if (!gaveUp) throw error
    log(`A change could not be taken back: ${String(error)}`)
    return { refused: "large" }
  }
  if (!("made" in admitted)) return { refused: "refused" in admitted ? admitted.refused : "unreadable" }
  const { records, left, exact } = taken!
  return { made: admitted.made, records, left: [...left.values()], exact }
}
