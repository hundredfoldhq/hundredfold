/** Undoes what a step did to text, lists and settings. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { ChangeRecord, Cut, Mark, Run, Snap, Step, UnitId, ValueChange } from "./change-types.js"
import {
  addCopy,
  addSpan,
  build,
  filtered,
  linkCopies,
  live,
  plain,
  snapshot,
  spanIds,
  unitKey,
  units,
  unitsIn,
  untouched,
  type Sequence,
} from "./change-values.js"
import type { Found, UndoContext } from "./change-context.js"

interface Spot {
  seq: Sequence
  index: number
}

type Item = ReturnType<typeof unitsIn>[number]

/** A unit the change copied elsewhere comes back as its copy is now, and not at all if that is gone. */
export function current(context: UndoContext, block: string): (id: UnitId, run: Run) => Run | null {
  return (id, run) => {
    // It is where it was, under another id: there is nothing to bring back.
    if (context.passed.has(unitKey(id))) return null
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

function insertText(text: Y.Text, index: number, items: Item[]): void {
  let at = index
  for (let i = 0; i < items.length; ) {
    const { value, attributes } = items[i]
    if (typeof value !== "string") {
      text.insertEmbed(at, build(value) as object, attributes)
      at++
      i++
      continue
    }
    let chunk = ""
    while (i < items.length && typeof items[i].value === "string" && isDeepStrictEqual(items[i].attributes, attributes)) {
      chunk += items[i++].value as string
    }
    text.insert(at, chunk, attributes)
    at += chunk.length
  }
}

function insertUnits(context: UndoContext, { seq, index }: Spot, items: Item[]): void {
  if (seq instanceof Y.Text) insertText(seq, index, items)
  else seq.insert(index, items.map((item) => build(item.value as Snap)))
  const fresh = [...units(seq, live)].slice(index, index + items.length)
  items.forEach((item, i) => {
    context.restored(item.id, [fresh[i].client, fresh[i].clock])
    if (typeof item.value !== "string") linkCopies(item.value, fresh[i].value, context.restored)
  })
}

function restoreCut(context: UndoContext, cut: Cut): void {
  const items = unitsIn(filtered({ kind: cut.kind, runs: cut.runs }, current(context, cut.path[0])))
  if (!items.length) return
  const spot = spotFor(context, cut)
  if (spot) insertUnits(context, spot, items)
  else if (items.some((item) => !context.typed.has(unitKey(item.id)))) context.leave(cut.path[0], "gone")
}

/** The characters of a cut that would be lost if there were nowhere to put them back. */
const losable = (context: UndoContext, { runs }: Cut): string[] =>
  unitsIn({ kind: "text", runs }).flatMap(({ id, value }) => {
    const key = unitKey(id)
    const elsewhere = context.passed.has(key) || context.typed.has(key) || context.copiedByChange.has(key)
    return typeof value === "string" && !elsewhere ? [value] : []
  })

/** What the change put into texts that are still there, one run of neighbours at a time. */
function putRuns(context: UndoContext): { ids: UnitId[]; chars: string[]; block: string }[] {
  const puts = context.record.steps.flatMap((step) => spanIds(step.puts))
  const own = puts.filter((id) => !context.movedByChange.has(unitKey(id)) && !context.stayed.has(unitKey(id)))
  const found = context.locate(own.map((id) => context.follow(id)))
  const there = own
    .flatMap((id) => {
      const at = found.get(unitKey(context.follow(id)))
      return at && at.seq instanceof Y.Text && typeof at.value === "string" ? [{ id, at }] : []
    })
    .sort((a, b) => a.at.index - b.at.index)
  const runs = new Map<Sequence, { ids: UnitId[]; chars: string[]; block: string; end: number }[]>()
  for (const { id, at } of there) {
    const list = runs.get(at.seq) ?? []
    runs.set(at.seq, list)
    let run = list.at(-1)
    if (run?.end !== at.index) {
      run = { ids: [], chars: [], block: context.blockOf(at.seq as Y.AbstractType<unknown>), end: at.index }
      list.push(run)
    }
    run.ids.push(id)
    run.chars.push(at.value as string)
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

/** A run cut into the stretches that were put in at once, which have ids in a row. */
function stretches({ ids, chars }: { ids: UnitId[]; chars: string[] }): string[] {
  const found: string[] = []
  ids.forEach(([client, clock], i) => {
    const before = ids[i - 1]
    if (before?.[0] === client && before[1] + 1 === clock) found[found.length - 1] += chars[i]
    else found.push(chars[i])
  })
  return found
}

/** Text a step took out that has nowhere to go back to. */
function lostText(context: UndoContext): { text: string; step: Step }[] {
  return context.record.steps.flatMap((step) =>
    step.cuts
      .filter((cut) => cut.kind === "text" && !spotFor(context, cut))
      .map((cut) => ({ text: losable(context, cut).join(""), step }))
      .filter(({ text }) => text),
  )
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
    const whole = run.chars.join("")
    const mayHold = ({ text, step }: { text: string; step: Step }): boolean => {
      const there = !step.oneAction || run.ids.some((id) => beside.get(step)!.has(unitKey(id)))
      return holds(whole, text) || (there && shares(text, whole))
    }
    if (!lost.some(mayHold) && !stretches(run).some((part) => holds(pool, part))) continue
    for (const id of run.ids) context.stayed.add(unitKey(id))
    context.leave(run.block, "kept")
  }
}

/** The blocks of `step` that lost text which is not known to have been copied anywhere. */
function uncopied(context: UndoContext, step: Step): string[] {
  const lost = ({ id, value }: Item): boolean => {
    const key = unitKey(id)
    const known = context.copiedByChange.has(key) || context.typed.has(key) || context.passed.has(key)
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
    return !context.movedByChange.has(key) && !context.stayed.has(key) && !context.taken.has(key)
  }
  for (const step of context.record.steps) {
    if (!step.removed.length && !step.added.length) continue
    const blocks = uncopied(context, step)
    if (!blocks.length) continue
    // All at once: a search for each character would take a long text's length squared.
    const put = spanIds(step.puts).filter(theirs).map((id) => context.follow(id))
    const there = context.locate(put)
    if (put.some((id) => !there.has(unitKey(id)))) blocks.forEach((block) => context.leave(block, "back"))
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
  insertUnits(context, { seq: text, index: 0 }, items)
  return true
}

/** A setting goes back only if it still holds what the change set. */
function revertValue(context: UndoContext, change: ValueChange): void {
  if (change.path.length === 1 && context.added.has(change.path[0])) return
  const map = context.resolve(change.path)
  if (!(map instanceof Y.Map)) return
  const now = map.has(change.key) ? snapshot(map.get(change.key), live) : undefined
  if (same(now, change.after)) return setBack(context, map, change)
  // Somebody has set it to what it was.
  if (same(now, change.before)) return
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

function format(found: Iterable<Found>, key: string, value: unknown): void {
  for (const [seq, list] of ranges(found)) {
    for (const [index, length] of list) (seq as Y.Text).format(index, length, { [key]: value })
  }
}

/** Marks that do the same thing, so that neighbours are formatted together. */
function alike(marks: NetMark[]): NetMark[][] {
  const groups = new Map<string, NetMark[]>()
  for (const mark of marks) {
    const name = JSON.stringify([mark.key, mark.before, mark.after])
    const group = groups.get(name)
    if (group) group.push(mark)
    else groups.set(name, [mark])
  }
  return [...groups.values()]
}

/**
 * Formatting goes back where it still is as the change left it. This runs before anything is brought back
 * from a copy, which carries its copy's formatting.
 */
export function revertFormatting(context: UndoContext): void {
  for (const group of alike(netMarks(context.record))) {
    const { key, before, after } = group[0]
    if (isDeepStrictEqual(before, after)) continue
    const found = [...context.locate(group.map((mark) => context.follow(mark.id))).values()]
    const holds = (unit: Found, value: unknown) => isDeepStrictEqual(unit.attributes[key] ?? null, value)
    for (const unit of found) {
      if (!holds(unit, after) && !holds(unit, before)) {
        context.leave(context.blockOf(unit.seq as Y.AbstractType<unknown>), "setting")
      }
    }
    format(found.filter((unit) => holds(unit, after)), key, before)
  }
}

/**
 * Characters brought back from the record itself have the formatting they were taken out with, which need not
 * be how the change left them. Nobody else can have formatted them since, so they go back to how they began.
 */
export function reformatRestored(context: UndoContext): void {
  for (const group of alike(netMarks(context.record))) {
    const ids = group.flatMap(({ id }) => {
      const back = context.copiedByChange.has(unitKey(id)) ? undefined : context.back.get(unitKey(id))
      return back ? [back] : []
    })
    format(context.locate(ids).values(), group[0].key, group[0].before)
  }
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
  for (const { from, to } of copies) {
    const before = taken.get(unitKey(from))
    const after = now.get(unitKey(to))?.attributes
    if (!before || !after) continue
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const mark = { spans: [] as Mark["spans"], key, before: before[key] ?? null, after: after[key] ?? null }
      if (isDeepStrictEqual(mark.before, mark.after)) continue
      addSpan(mark.spans, to)
      step.marks.push(mark)
    }
  }
}

export function undoContent(context: UndoContext, step: Step, settled: Set<ValueChange>): void {
  for (const change of [...step.values].reverse()) if (!settled.has(change)) revertValue(context, change)
  for (const cut of [...step.cuts].reverse()) restoreCut(context, cut)
  removePuts(context, step)
}
