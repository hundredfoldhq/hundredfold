/** Undoes what a step did to text, lists and settings. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { ChangeRecord, Cut, Mark, Run, Snap, Step, UnitId, ValueChange } from "./change-types.js"
import {
  addCopy,
  addSpan,
  build,
  charsIn,
  differences,
  idsIn,
  filtered,
  formatTexts,
  insertText,
  linkCopies,
  live,
  markOn,
  plain,
  snapshot,
  spanIds,
  stretchOf,
  unitKey,
  unitsIn,
  untouched,
  type Formatting,
  type Sequence,
} from "./change-values.js"
import type { Found, UndoContext } from "./change-context.js"
import { linesToReturn } from "./change-hanging.js"

interface Spot {
  seq: Sequence
  index: number
}

type Item = ReturnType<typeof unitsIn>[number]

/** Whether it is where it was, under another id, is in the note again, or stays where it is. */
const settled = (context: UndoContext, key: string): boolean =>
  context.passed.has(key) || context.held(key) || context.kept.has(key)

/** A unit the change copied elsewhere comes back as its copy is now, and not at all if that is gone. */
export function current(context: UndoContext, block: string): (id: UnitId, run: Run) => Run | null {
  return (id, run) => {
    // Nothing to bring back.
    if (settled(context, unitKey(id))) return null
    const original = context.movedByChange.get(unitKey(id))
    if (original && context.restoring.has(unitKey(original))) return null
    const atStart = context.copiedByChange.get(unitKey(id))
    if (atStart === undefined) return run
    if (!atStart) {
      // Somebody removed it from where the change had put it.
      if (!context.typed.has(unitKey(id))) context.leave(block, "gone")
      return null
    }
    const copy = context.copyOf(id) ?? atStart
    const items = typeof copy.value === "string" ? copy.value : [snapshot(copy.value, live)]
    return [id[0], id[1], items, copy.attributes]
  }
}

const fits = (seq: unknown, kind: Cut["kind"]): seq is Sequence =>
  kind === "text" ? seq instanceof Y.Text : seq instanceof Y.Array

function beside(context: UndoContext, id: UnitId | undefined, kind: Cut["kind"], offset: number): Spot | null {
  const found = id && context.find(context.follow(id))
  return found && fits(found.seq, kind) ? { seq: found.seq, index: found.index + offset } : null
}

/** Where the removed units' own empty place still is. */
function tombstone(context: UndoContext, id: UnitId, kind: Cut["kind"]): Spot | null {
  const target = context.item(id)
  if (!target || !fits(target.parent, kind)) return null
  let index = 0
  for (let item = target.parent._start; item && item !== target; item = item.right) {
    if (!item.deleted && item.countable) index += item.length
  }
  return { seq: target.parent, index }
}

/** Whether what stood before was copied elsewhere and has since been erased there. */
function neighbourErased(context: UndoContext, { left }: Cut): boolean {
  if (!left) return false
  const now = context.follow(left)
  return unitKey(now) !== unitKey(left) && !context.find(now)
}

/** After what stood before, else where they were, else before what stood after, else at the end. */
function spotFor(context: UndoContext, cut: Cut): Spot | null {
  const at =
    beside(context, cut.left, cut.kind, 1) ??
    tombstone(context, [cut.runs[0][0], cut.runs[0][1]], cut.kind) ??
    beside(context, cut.right, cut.kind, 0)
  if (at) return at
  const seq = context.resolve(cut.path)
  return fits(seq, cut.kind) ? { seq, index: seq.length } : null
}

/**
 * The ids and values of what this document has put into `seq` since its clock stood at `from`, in order. Read off the
 * last of its own writing, as going along `seq` to the place takes the length of all before it. Asked in the
 * transaction that wrote them, before any is joined to what was there.
 */
function putSince(seq: Sequence, from: number): { client: number; clock: number; value: unknown }[] {
  const doc = seq.doc as Y.Doc
  const written = doc.store.clients.get(doc.clientID) ?? []
  const found: { client: number; clock: number; value: unknown }[] = []
  for (let i = written.length - 1; i >= 0 && written[i].id.clock + written[i].length > from; i--) {
    const item = written[i]
    // What an embed or a block holds is written with it, into itself.
    if (!(item instanceof Y.Item) || item.parent !== seq || !item.countable) continue
    const value = stretchOf(item)
    for (let at = item.length - 1; at >= 0; at--) {
      found.push({ client: item.id.client, clock: item.id.clock + at, value: value[at] })
    }
  }
  return found.reverse()
}

function insertUnits(context: UndoContext, { seq, index }: Spot, items: Item[]): void {
  const from = Y.getState(context.doc.store, context.doc.clientID)
  if (seq instanceof Y.Text) insertText(seq, index, items)
  else seq.insert(index, items.map((item) => build(item.value as Snap)))
  const fresh = putSince(seq, from)
  items.forEach((item, i) => {
    context.restored(item.id, [fresh[i].client, fresh[i].clock])
    if (typeof item.value !== "string") linkCopies(item.value, fresh[i].value, context.restored)
  })
}

interface Piece {
  /** Characters of the same cut that are there already: these go after the one, else before the other. */
  after?: UnitId
  before?: UnitId
  items: Item[]
}

/**
 * What is to be put back of a cut, in the pieces that characters already there divide it into. A split and a join, a
 * restore or an undo can put some of a cut back and leave the rest, which then does not all belong in one spot.
 */
function piecesOfCut(context: UndoContext, { kind, runs }: Pick<Cut, "kind" | "runs">, items: Item[]): Piece[] {
  const wanted = new Map(items.map((item) => [unitKey(item.id), item]))
  const all = unitsIn({ kind, runs })
  const standsAs = ({ id }: Item): UnitId | undefined =>
    context.standing.get(unitKey(id)) ??
    (context.passed.has(unitKey(id)) || context.twice.has(unitKey(id)) ? context.follow(id) : undefined)
  // All at once: a search for each character would take a long text's length squared.
  const back = context.locate(all.map(standsAs).filter((id) => id !== undefined))
  let piece: Piece = { items: [] }
  const pieces = [piece]
  for (const unit of all) {
    const item = wanted.get(unitKey(unit.id))
    if (item) {
      piece.items.push(item)
      continue
    }
    const there = standsAs(unit)
    if (!there || !back.has(unitKey(there))) continue
    if (piece.items.length) {
      // What a split or a join put back is found by what stood before the cut, as it always was.
      if (context.held(unitKey(unit.id))) piece.before = there
      pieces.push((piece = { items: [] }))
    }
    piece.after = there
  }
  return pieces.filter((one) => one.items.length)
}

const besidePiece = (context: UndoContext, { after, before }: Piece, kind: Cut["kind"]): Spot | null =>
  beside(context, after, kind, 1) ?? beside(context, before, kind, 0)

function restorePiece(context: UndoContext, cut: Cut, piece: Piece): void {
  const spot = besidePiece(context, piece, cut.kind) ?? spotFor(context, cut)
  if (spot) insertUnits(context, spot, piece.items)
  else if (piece.items.some((item) => !context.typed.has(unitKey(item.id)))) context.leave(cut.path[0], "gone")
}

function restoreCut(context: UndoContext, cut: Cut): void {
  const items = unitsIn(filtered({ kind: cut.kind, runs: cut.runs }, current(context, cut.path[0])))
  if (!items.length) return
  // What comes back may then not be where it stood, which the page is to say.
  if (neighbourErased(context, cut)) context.leave(cut.path[0], "kept")
  for (const piece of piecesOfCut(context, cut, items)) restorePiece(context, cut, piece)
}

/** The characters of `snap` that would be lost if there were nowhere to put them back. */
const losable = (context: UndoContext, snap: Snap): string =>
  charsIn(snap)
    .filter(({ id }) => {
      const key = unitKey(id)
      // A copy whose original comes back from where it was is not what would be lost.
      const original = context.movedByChange.get(key)
      if (original && context.restoring.has(unitKey(original))) return false
      if (context.passed.has(key) || context.held(key)) return false
      return !context.typed.has(key) && !context.copiedByChange.has(key)
    })
    .map(({ value }) => value)
    .join("")

interface Put {
  /** The ids it was put in under, and what it was called before this undo touched anything. */
  ids: UnitId[]
  was: UnitId
  at: Found
}

interface PutRun {
  chars: Put[]
  text: string
  block: string
  end: number
}

/** The characters of the change's own that are in a text, one entry for each. */
function stillPut(context: UndoContext): Put[] {
  const all = [...context.own].map(([key, ids]) => ({ ids, was: key.split(":").map(Number) as UnitId }))
  const found = context.locate(all.map(({ was }) => context.follow(was)))
  return all.flatMap((one) => {
    const at = found.get(unitKey(context.follow(one.was)))
    return at && at.seq instanceof Y.Text && typeof at.value === "string" ? [{ ...one, at }] : []
  })
}

/** What the change put into texts that are still there, one run of neighbours at a time. */
function putRuns(context: UndoContext): PutRun[] {
  const runs = new Map<Sequence, PutRun[]>()
  for (const put of stillPut(context).sort((a, b) => a.at.index - b.at.index)) {
    const { seq, index, value } = put.at
    const list = runs.get(seq) ?? []
    runs.set(seq, list)
    let run = list.at(-1)
    if (run?.end !== index) {
      run = { chars: [], text: "", block: context.blockOf(seq as Y.AbstractType<unknown>), end: index }
      list.push(run)
    }
    run.chars.push(put)
    run.text += value as string
    run.end++
  }
  return [...runs.values()].flat()
}

/** Whether `whole` holds every character of `part` as often as `part` does, in any order. */
function holds(whole: string, part: string): boolean {
  const left = new Map<string, number>()
  for (let i = 0; i < whole.length; i++) left.set(whole[i], (left.get(whole[i]) ?? 0) + 1)
  for (let i = 0; i < part.length; i++) {
    const count = left.get(part[i])
    if (!count) return false
    left.set(part[i], count - 1)
  }
  return true
}

const shares = (a: string, b: string): boolean => {
  const found = new Set(a)
  return [...b].some((c) => found.has(c))
}

/** A run cut into the parts that were put in at once, which have ids in a row. */
function putAtOnce({ chars }: PutRun): string[] {
  const found: string[] = []
  chars.forEach(({ was, at }, i) => {
    const before = chars[i - 1]?.was
    if (before?.[0] === was[0] && before[1] + 1 === was[1]) found[found.length - 1] += at.value as string
    else found.push(at.value as string)
  })
  return found
}

/**
 * Whether a value is still as the change left it. Its texts also have to be of the change's own characters,
 * none of them one that is to stay: somebody who has written the same words in their place has written theirs.
 */
function asLeft(context: UndoContext, now: Snap | undefined, after: Snap | undefined): boolean {
  if (!same(now, after)) return false
  if (!now || !after) return true
  const left = new Set(idsIn(after).map((id) => unitKey(context.follow(id))))
  return idsIn(now).every((id) => left.has(unitKey(id)) && !context.kept.has(unitKey(id)))
}

/**
 * Whether somebody has set a value to what it was before the change. A text that reads so through words the
 * change put there has not been: the undo takes those away.
 */
function alreadyBack(context: UndoContext, now: Snap | undefined, before: Snap | undefined): boolean {
  if (!same(now, before)) return false
  return !now || !idsIn(now).some((id) => context.everOwn.has(unitKey(id)))
}

/** The places of the texts that the change took others' words out of: by cutting there, or with the whole text. */
function wordsTaken(context: UndoContext): Set<string> {
  const { steps } = context.record
  const cut = steps.flatMap((step) => step.cuts.map(({ path, kind, runs }) => ({ at: path, snap: { kind, runs } as Snap })))
  const replaced = steps.flatMap((step) =>
    step.values.flatMap(({ path, key, before }) => (before?.kind === "text" ? [{ at: [...path, key], snap: before }] : [])),
  )
  return new Set([...cut, ...replaced].filter(({ snap }) => losable(context, snap)).map(({ at }) => JSON.stringify(at)))
}

/** Whether `change` took out a text that has to be there again for others' words to go back in it. */
function tookWords(context: UndoContext, { path, key, before }: ValueChange): boolean {
  if (before?.kind !== "text") return false
  context.wordsTaken ??= wordsTaken(context)
  return context.wordsTaken.has(JSON.stringify([...path, key]))
}

/**
 * A block or canvas element the change made keeps what the change left it with. A block that only took another's
 * place, in a change of kind, is that block still, and a text replaced in it goes back.
 */
function staysAsMade(context: UndoContext, change: ValueChange): boolean {
  const { path, before } = change
  if (tookWords(context, change)) return false
  if (context.finishing.is(change)) return true
  const swapped = before?.kind === "text" && context.record.replaced.some(([, fresh]) => fresh === path[0])
  return path.length === 1 && context.added.has(path[0]) && !swapped
}

/** Whether `revertValue` will put back what `change` replaced. */
function putsBack(context: UndoContext, change: ValueChange): boolean {
  const { path, key, before, after } = change
  if (staysAsMade(context, change)) return false
  const map = context.resolve(path)
  if (!(map instanceof Y.Map)) return false
  if (before?.kind === "text" && after?.kind === "text" && map.get(key) instanceof Y.Text) return true
  const now = map.has(key) ? snapshot(map.get(key), live) : undefined
  return asLeft(context, now, after) || alreadyBack(context, now, before)
}

/** Text a step took out, or replaced, that has nowhere to go back to. */
function lostText(context: UndoContext): { text: string; step: Step }[] {
  return context.record.steps.flatMap((step) => {
    const cuts = step.cuts.filter((cut) => !spotFor(context, cut)).map(({ kind, runs }): Snap => ({ kind, runs }))
    const replaced = step.values.flatMap((change) =>
      change.before && !putsBack(context, change) ? [change.before] : [],
    )
    return [...cuts, ...replaced].map((snap) => ({ text: losable(context, snap), step })).filter(({ text }) => text)
  })
}

/** Leaves a run where it is, and takes away what this undo has already brought back of it elsewhere. */
function keep(context: UndoContext, { chars, block }: PutRun): void {
  const again: UnitId[] = []
  for (const { ids, was } of chars) {
    const now = context.follow(was)
    for (const id of [...ids, was, now]) context.stayed.add(unitKey(id))
    context.kept.add(unitKey(now))
    for (const id of ids) {
      context.kept.add(unitKey(id))
      // A block this undo brought back may hold the character under one of its earlier ids.
      const back = context.back.get(unitKey(id))
      if (back && unitKey(back) !== unitKey(now)) again.push(back)
    }
  }
  removeUnits(context, again)
  context.leave(block, "kept")
}

/**
 * Text the change took out, whose old home is gone, may be what it put elsewhere without that being known.
 * Removing the change's text could then remove the last of it, so a run that could hold any of it stays, all
 * of it: one holding all of some lost text, or a stretch that is nothing but lost characters, both in any
 * order since others move pieces about; and, where a copy could be there, one that shares any character. That
 * is in the step that lost the text, or anywhere if that step's copies are not all known.
 */
export function keepStranded(context: UndoContext): void {
  const lost = lostText(context)
  if (!lost.length) return
  const pool = lost.map(({ text }) => text).join("")
  const beside = new Map(lost.map(({ step }) => [step, new Set(spanIds(step.puts).map(unitKey))]))
  for (const run of putRuns(context)) {
    const mayHold = ({ text, step }: { text: string; step: Step }): boolean => {
      const there = !step.oneAction || run.chars.some(({ ids }) => ids.some((id) => beside.get(step)!.has(unitKey(id))))
      return holds(run.text, text) || (there && shares(text, run.text))
    }
    if (lost.some(mayHold) || putAtOnce(run).some((part) => holds(pool, part))) keep(context, run)
  }
}

/** The blocks of `step` that lost text which is not known to have been copied anywhere. */
function uncopied(context: UndoContext, step: Step): string[] {
  const lost = ({ id, value }: Item): boolean => {
    const key = unitKey(id)
    const back = context.passed.has(key) || context.held(key)
    const known = back || context.copiedByChange.has(key) || context.typed.has(key)
    return typeof value === "string" && !known
  }
  const cut = step.cuts.filter(({ kind, runs }) => kind === "text" && unitsIn({ kind, runs }).some(lost))
  const removed = step.removed.filter(({ snap }) => {
    const text = snap.kind === "map" ? snap.entries.find(([key]) => key === "prop:text")?.[1] : undefined
    return !!text && unitsIn(text).some(lost)
  })
  return [...cut.map(({ path }) => path[0]), ...removed.map(({ id }) => id)]
}

/**
 * A copy that was not known comes back as its original, whatever has been done to it since. Where a change took
 * blocks in or out, lost text it is not known to have copied, and somebody has since deleted text it put in,
 * what comes back may be what they deleted.
 */
export function noteReturned(context: UndoContext): void {
  const theirs = (id: UnitId): boolean => {
    const key = unitKey(id)
    return !context.movedByChange.has(key) && !context.stayed.has(key)
  }
  const { steps } = context.record
  const blocks = steps.map((step) => (step.removed.length || step.added.length ? uncopied(context, step) : []))
  if (blocks.every((lost) => !lost.length)) return
  // Taken out by the change itself. What it moved on, as a join does what a split cut, is followed there instead.
  const dropped = (id: UnitId): boolean => context.taken.has(unitKey(id))
  const puts = steps.map((step) => spanIds(step.puts).filter(theirs).map((id) => context.follow(id)))
  // All at once: a search for each character, or for each step, would take a long text's length squared.
  const there = context.locate(puts.flat().filter((id) => !dropped(id)))
  const missing = puts.map((put) => put.some((id) => !dropped(id) && !there.has(unitKey(id))))
  let later = false
  // From the last step back, so that each knows of those after it without going through them again.
  for (let i = steps.length - 1; i >= 0; i--) {
    // Cut a second time with no copy known, it may be among what a later step put in.
    if (missing[i] || (later && puts[i].some(dropped))) blocks[i].forEach((block) => context.leave(block, "back"))
    later ||= missing[i]
  }
}

/** Neighbouring indexes in one sequence, as ranges, last first. */
function ranges(found: Iterable<Found>): Map<Sequence, [number, number][]> {
  const indexes = new Map<Sequence, number[]>()
  for (const { seq, index } of found) {
    const list = indexes.get(seq)
    if (list) list.push(index)
    else indexes.set(seq, [index])
  }
  return new Map(
    [...indexes].map(([seq, list]) => {
      const out: [number, number][] = []
      for (const index of list.sort((a, b) => b - a)) {
        const last = out.at(-1)
        if (last && last[0] === index + 1) out[out.length - 1] = [index, last[1] + 1]
        else out.push([index, 1])
      }
      return [seq, out]
    }),
  )
}

function removeUnits(context: UndoContext, ids: UnitId[]): void {
  const found = context.locate(ids)
  for (const [seq, list] of ranges(found.values())) {
    for (const [index, length] of list) seq.delete(index, length)
  }
}

/** A list entry that is a map or text of its own goes only if nobody has added to it. */
function removePuts(context: UndoContext, step: Step): void {
  const elements = new Map(
    step.elements.map(([client, clock, snap]) => [unitKey(context.follow([client, clock])), snap]),
  )
  const own = spanIds(step.puts).filter(
    (id) => !context.movedByChange.has(unitKey(id)) && !context.stayed.has(unitKey(id)),
  )
  const ids = own.map((id) => context.follow(id))
  removeUnits(context, ids.filter((id) => !elements.has(unitKey(id))))
  // Innermost first, which was put in last: an entry goes only once what the change put in it has gone.
  for (const id of ids.filter((one) => elements.has(unitKey(one))).reverse()) {
    const found = context.find(id)
    if (!found) continue
    if (untouched(found.value, elements.get(unitKey(id)) as Snap)) removeUnits(context, [id])
    else context.leave(context.blockOf(found.seq as Y.AbstractType<unknown>), "kept")
  }
}

const same = (a: Snap | undefined, b: Snap | undefined): boolean =>
  a && b ? isDeepStrictEqual(plain(a), plain(b)) : a === b

function setBack(context: UndoContext, map: Y.Map<unknown>, { path, key, before }: ValueChange): void {
  if (!before) return void map.delete(key)
  const snap = filtered(before, current(context, path[0]))
  map.set(key, build(snap))
  linkCopies(snap, map.get(key), context.restored)
}

/** A text put in place of another and typed in since: the old words go back in front of the new ones. */
function putOldWords(context: UndoContext, text: unknown, { path, before, after }: ValueChange): boolean {
  if (before?.kind !== "text" || after?.kind !== "text" || !(text instanceof Y.Text)) return false
  const items = unitsIn(filtered(before, current(context, path[0])))
  for (const piece of piecesOfCut(context, { kind: "text", runs: before.runs }, items)) {
    const spot = besidePiece(context, piece, "text")
    insertUnits(context, spot?.seq === text ? spot : { seq: text, index: 0 }, piece.items)
  }
  return true
}

/**
 * A part of something the change added inside a block, which goes at the end or not at all: an element or a mind
 * map's node only if it is still as the change made it. What somebody else wrote in a cell of an added row or
 * column goes back all the same, and then keeps that there.
 */
function awaits(context: UndoContext, change: ValueChange): boolean {
  const thing = context.thingAt(change)
  if (!thing) return false
  if (thing.kind === "line") {
    context.going.add(thing)
    if (tookWords(context, change)) return false
  } else {
    const map = context.resolve(change.path)
    if (!(map instanceof Y.Map) || !map.has(change.key)) return true
    const made = thing.kind === "element" ? context.finishing.finished(thing) : change.after
    if (asLeft(context, snapshot(map.get(change.key), live), made)) context.going.add(thing)
    else context.leave(change.path[0], "kept")
  }
  return true
}

/** A setting goes back only if it still holds what the change set. */
function revertValue(context: UndoContext, change: ValueChange): void {
  if (staysAsMade(context, change) || awaits(context, change)) return
  const map = context.resolve(change.path)
  if (!(map instanceof Y.Map)) {
    // Its block is gone, and with it the place for the words that were replaced there.
    if (change.before && losable(context, change.before)) context.leave(change.path[0], "gone")
    return
  }
  const now = map.has(change.key) ? snapshot(map.get(change.key), live) : undefined
  if (asLeft(context, now, change.after)) return setBack(context, map, change)
  if (alreadyBack(context, now, change.before)) return
  if (!putOldWords(context, map.get(change.key), change)) context.leave(change.path[0], "setting")
}

/** What the whole change did to one character's formatting. */
interface NetMark {
  /** The first id the character had in the change. */
  id: UnitId
  key: string
  before: unknown
  after: unknown
}

/** A character the change both copied and formatted went from how it began to how it was left. */
function netMarks(record: ChangeRecord): NetMark[] {
  const began = new Map<string, UnitId>()
  for (const [client, clock, toClient, toClock, length] of record.copies) {
    for (let i = 0; i < length; i++) {
      const from: UnitId = [client, clock + i]
      began.set(unitKey([toClient, toClock + i]), began.get(unitKey(from)) ?? from)
    }
  }
  const nets = new Map<string, NetMark>()
  for (const { spans, key, before, after } of record.steps.flatMap((step) => step.marks)) {
    for (const unit of spanIds(spans)) {
      const id = began.get(unitKey(unit)) ?? unit
      const name = JSON.stringify([id, key])
      const net = nets.get(name)
      if (net) net.after = after
      else nets.set(name, { id, key, before, after })
    }
  }
  return [...nets.values()]
}

/** By the character, as it is now called: the marks of it that are in question. */
type ByCharacter = Map<string, { id: UnitId; marks: NetMark[] }>

function byCharacter(marks: NetMark[], nowCalled: (mark: NetMark) => UnitId | undefined): ByCharacter {
  const found: ByCharacter = new Map()
  for (const mark of marks) {
    const id = nowCalled(mark)
    if (!id) continue
    const held = found.get(unitKey(id))
    if (held) held.marks.push(mark)
    else found.set(unitKey(id), { id, marks: [mark] })
  }
  return found
}

interface Marked {
  at: number
  marks: NetMark[]
}

/** The characters from `at` up to `end`, which are to have `key` as `value`. */
interface MarkRun {
  at: number
  end: number
  key: string
  value: unknown
}

/**
 * Each mark over as many neighbours as are to have the same of it, whatever else they are to have: cut where another
 * mark begins or ends, it would be written once more there.
 */
function markRuns(found: Marked[]): MarkRun[] {
  const runs: MarkRun[] = []
  const latest = new Map<string, MarkRun>()
  for (const { at, marks } of found.sort((a, b) => a.at - b.at)) {
    for (const [key, value] of new Map(marks.map(({ key, before }) => [key, before]))) {
      const name = JSON.stringify([key, value])
      const last = latest.get(name)
      if (last?.end === at) {
        last.end++
        continue
      }
      const run = { at, end: at + 1, key, value }
      latest.set(name, run)
      runs.push(run)
    }
  }
  return runs
}

/** Marks that stand over the same characters are put on them together. In the order of where they begin. */
function stretchesOf(runs: MarkRun[]): Formatting[] {
  const same = new Map<string, { at: number; length: number; marks: [string, unknown][] }>()
  for (const { at, end, key, value } of runs) {
    const held = same.get(`${at}:${end}`)
    if (held) held.marks.push([key, value])
    else same.set(`${at}:${end}`, { at, length: end - at, marks: [[key, value]] })
  }
  return [...same.values()]
    .sort((a, b) => a.at - b.at)
    .map(({ at, length, marks }) => ({ at, length, attributes: Object.fromEntries(marks) }))
}

/** `stretches`, which are in the order of where they begin, in sets of which none holds two that overlap. */
function inPasses(stretches: Formatting[]): Formatting[][] {
  const passes: Formatting[][] = []
  for (const stretch of stretches) {
    const free = passes.find((pass) => pass.at(-1)!.at + pass.at(-1)!.length <= stretch.at)
    if (free) free.push(stretch)
    else passes.push([stretch])
  }
  return passes
}

/**
 * Sets each character's marks back to how they began, those that `goes` answers for. Each text is gone along once, and
 * only the marks in question are read: this costs what the change formatted, not what else is.
 */
function setMarks(
  context: UndoContext, wanted: ByCharacter, goes: (mark: NetMark, now: unknown, seq: Sequence) => boolean,
): void {
  const texts = new Map<Y.Text, Marked[]>()
  context.visit([...wanted.values()].map(({ id }) => id), (id, seq, at, _value, force) => {
    const asked = wanted.get(unitKey(id))!.marks
    context.count(asked.length)
    const marks = asked.filter((mark) => goes(mark, force.of(mark.key) ?? null, seq))
    if (!marks.length) return
    const list = texts.get(seq as Y.Text)
    if (list) list.push({ at, marks })
    else texts.set(seq as Y.Text, [{ at, marks }])
  })
  for (const [text, found] of texts) writeMarks(context, text, inPasses(stretchesOf(markRuns(found))))
}

/** Each pass goes along the text again, which is counted first: writing as it goes, about twice what looking does. */
function writeMarks(context: UndoContext, text: Y.Text, passes: Formatting[][]): void {
  let items = 0
  for (let item = text._start; item; item = item.right) items++
  context.count(2 * passes.length * items)
  for (const pass of passes) formatTexts(text, pass)
}

/**
 * Formatting goes back where it still is as the change left it. This runs before anything is brought back
 * from a copy, which carries its copy's formatting.
 */
export function revertFormatting(context: UndoContext): void {
  const changed = netMarks(context.record).filter(({ before, after }) => !isDeepStrictEqual(before, after))
  setMarks(context, byCharacter(changed, ({ id }) => context.follow(id)), ({ before, after }, now, seq) => {
    if (isDeepStrictEqual(now, after)) return true
    if (!isDeepStrictEqual(now, before)) context.leave(context.blockOf(seq as Y.AbstractType<unknown>), "setting")
    return false
  })
}

/**
 * Characters brought back from the record itself have the formatting they were taken out with, which need not
 * be how the change left them. Nobody else can have formatted them since, so they go back to how they began.
 */
export function reformatRestored(context: UndoContext): void {
  const back = ({ id }: NetMark): UnitId | undefined =>
    context.copiedByChange.has(unitKey(id)) ? undefined : context.back.get(unitKey(id))
  setMarks(context, byCharacter(netMarks(context.record), back), () => true)
}

const isSetting = (snap: Snap | undefined): boolean => !snap || snap.kind === "json"

/**
 * A plain setting the change set more than once went from what it first held to what it was left with.
 * Undone a step at a time, somebody else's choice of a value it only passed through would be taken back.
 * Answers with the changes dealt with here; the rest hold content and go back step by step.
 */
export function revertSettings(context: UndoContext): Set<ValueChange> {
  const settings = new Map<string, ValueChange[]>()
  for (const change of context.record.steps.flatMap((step) => step.values)) {
    const name = JSON.stringify([change.path, change.key])
    const list = settings.get(name)
    if (list) list.push(change)
    else settings.set(name, [change])
  }
  const done = new Set<ValueChange>()
  for (const list of settings.values()) {
    if (!list.every(({ before, after }) => isSetting(before) && isSetting(after))) continue
    for (const change of list) done.add(change)
    const net = { ...list[0], after: list[list.length - 1].after }
    if (!same(net.before, net.after)) revertValue(context, net)
  }
  return done
}

/** Last of all: the copies of everything that is now back where it was. */
export function removeCopies(context: UndoContext): void {
  const copies: UnitId[] = []
  const stranded: UnitId[] = []
  for (const [key, original] of context.movedByChange) {
    // Text that ended where it began is not a copy of anything that is to go back.
    if (context.passed.has(unitKey(original))) continue
    const back = context.back.get(unitKey(original))
    const copy = context.follow(key.split(":").map(Number) as UnitId)
    if (!back) {
      stranded.push(copy)
      continue
    }
    // A copy that was itself put back is the text that is wanted.
    if (unitKey(copy) === unitKey(back)) continue
    addCopy(context.made, copy, back)
    copies.push(copy)
  }
  removeUnits(context, copies)
  // A kind that stayed keeps its text, and that is reported as the kind.
  const swapped = new Set(context.renames.values())
  for (const { seq } of context.locate(stranded).values()) {
    const block = context.blockOf(seq as Y.AbstractType<unknown>)
    if (!swapped.has(block)) context.leave(block, "kept")
  }
}

/** The formatting of everything a step took out, by id. */
function formattingTaken(step: Step): Map<string, Record<string, unknown>> {
  const taken = new Map<string, Record<string, unknown>>()
  const note = (snap: Snap): void => {
    if (snap.kind === "map") return void snap.entries.forEach(([, value]) => note(value))
    for (const { id, value, attributes } of unitsIn(snap)) {
      if (typeof value !== "string") note(value)
      else if (snap.kind === "text") taken.set(unitKey(id), attributes)
    }
  }
  for (const { kind, runs } of step.cuts) note({ kind, runs })
  for (const { snap } of step.removed) note(snap)
  return taken
}

/**
 * Where the undo put something back formatted differently from what it took out to do so, its record says so
 * in marks. Without them, undoing the undo could not give the formatting back.
 */
export function noteReformatting(context: UndoContext, step: Step): void {
  const taken = formattingTaken(step)
  const copies = context.made.flatMap(([client, clock, toClient, toClock, length]) =>
    Array.from({ length }, (_, i) => ({ from: [client, clock + i] as UnitId, to: [toClient, toClock + i] as UnitId })),
  )
  const now = context.locate(copies.map((copy) => copy.to))
  const apart = differences()
  for (const { from, to } of copies) {
    const before = taken.get(unitKey(from))
    const after = now.get(unitKey(to))?.attributes
    if (!before || !after) continue
    for (const [key, was] of Object.entries(apart(before, after))) {
      const mark = { spans: [] as Mark["spans"], key, before: was, after: markOn(after, key) }
      addSpan(mark.spans, to)
      step.marks.push(mark)
    }
  }
}

/**
 * A row or column the change both added and took out comes back once others' words are back in it, as it was when it
 * went but for the change's own words. Without its settings nobody would see them.
 */
export function returnLines(context: UndoContext): void {
  const { lines, taken } = linesToReturn(context.blocks, context.record, context.things)
  for (const line of lines) context.going.add(line)
  const others = (id: UnitId, run: Run): Run | null => (context.typed.has(unitKey(id)) ? null : run)
  for (const change of taken) {
    const map = context.resolve(change.path) as Y.Map<unknown>
    setBack(context, map, { ...change, before: filtered(change.before as Snap, others) })
  }
}

export function undoContent(context: UndoContext, step: Step, settled: Set<ValueChange>): void {
  for (const change of [...step.values].reverse()) if (!settled.has(change)) revertValue(context, change)
  for (const cut of [...step.cuts].reverse()) restoreCut(context, cut)
  removePuts(context, step)
}
