/** Builds a change record, one transaction at a time. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import type * as Y from "yjs"
import type { Added, ChangeRecord, Copy, Mark, Move, Place, Removed, Snap, Step, UnitId } from "./change-types.js"
import { addCopy, addSpan, append, spanIds, unitKey, unitsIn, without } from "./change-values.js"
import { marksOf, readTransaction, type Candidate, type Reading } from "./change-diff.js"
import { edited, unbroken, type Align, type Pair } from "./change-match.js"
import { takenBack, type Item } from "./change-readded.js"
import { shaped, tookPlace } from "./change-shape.js"
import { blocksOf, parentsOf, placeOf, type Blocks, type ChildRef } from "./change-tree.js"

/** How many unmatched runs and blocks are remembered while a change is still being made. */
const WINDOW = 100

export function entryOf(snap: Snap, key: string): Snap | undefined {
  return snap.kind === "map" ? snap.entries.find(([name]) => name === key)?.[1] : undefined
}

export function childrenIn(snap: Snap): ChildRef[] {
  const list = entryOf(snap, "sys:children")
  return list ? unitsIn(list).map((unit) => ({ child: jsonOf(unit.value) as string, ref: unit.id })) : []
}

const jsonOf = (value: string | Snap | undefined): unknown =>
  typeof value === "object" && value.kind === "json" ? value.value : value

function textUnits(snap: Snap) {
  const text = entryOf(snap, "prop:text")
  return text ? unitsIn(text) : []
}

/** The characters with their formatting, to tell whether two texts are the same. */
const textSignature = (snap: Snap): unknown[] => textUnits(snap).map((unit) => [unit.value, unit.attributes])

/** The child lists of blocks that came or went count as references made or lost. */
function readBlockLists(reading: Reading): void {
  for (const { id, snap } of reading.step.removed) {
    const before = childrenIn(snap)
    reading.lists.set(id, before)
    before.forEach((ref, index) => reading.lost.set(ref.child, { parent: id, before, index }))
  }
  for (const { id, snap } of reading.step.added) {
    const after = childrenIn(snap)
    after.forEach((ref, index) => reading.made.set(ref.child, { parent: id, after, index }))
  }
}

function lostPlace(reading: Reading, id: string): Place | undefined {
  const lost = reading.lost.get(id)
  return lost && placeOf(lost.parent, lost.before, lost.index)
}

function madePlace(reading: Reading, id: string): Place | undefined {
  const made = reading.made.get(id)
  return made && placeOf(made.parent, made.after, made.index)
}

/** The parents above `from` as they were before the transaction. */
function ancestorsBefore(reading: Reading, parents: Map<string, string[]>, from: string): string[] {
  const up: string[] = []
  let current = from
  for (;;) {
    const next = reading.lost.get(current)?.parent ?? (reading.made.has(current) ? undefined : parents.get(current)?.[0])
    if (!next || next === from || up.includes(next)) return up
    up.push(next)
    current = next
  }
}

function movesOf(reading: Reading): Move[] {
  const { step, lost, made } = reading
  const whole = new Set([...step.added, ...step.removed].map((block) => block.id))
  const moves: Move[] = []
  for (const id of new Set([...lost.keys(), ...made.keys()])) {
    if (whole.has(id)) continue
    const to = made.get(id)
    moves.push({ id, from: lostPlace(reading, id), to: to && { parent: to.parent, ref: to.after[to.index].ref } })
  }
  return moves
}

/**
 * A block's old place is among the siblings it had before the change, not those left by the change's earlier
 * transactions. `first` keeps each child list as the change first found it.
 */
function fromTheStart(reading: Reading, first: Map<string, ChildRef[]>): void {
  for (const [parent, list] of reading.lists) if (!first.has(parent)) first.set(parent, list)
  for (const [id, gone] of reading.lost) {
    const before = first.get(gone.parent) as ChildRef[]
    const ref = unitKey(gone.before[gone.index].ref)
    const index = before.findIndex((entry) => unitKey(entry.ref) === ref)
    if (index >= 0) reading.lost.set(id, { parent: gone.parent, before, index })
  }
}

const characters = (items: Item[]): Pick<Candidate, "signature" | "formats" | "ids"> => ({
  signature: items.map((item) => JSON.stringify(item.value)),
  formats: items.map((item) => item.attributes),
  ids: items.map((item) => item.id),
})

/** The end of a block's own text, as something a copy may have been made from or to. */
function endOf(items: Item[], block: string): Candidate | null {
  if (!items.length || items.some((item) => typeof item.value !== "string")) return null
  return { ...characters(items), whole: false, block }
}

const wholeText = ({ id, snap }: Removed | Added, place: Place | undefined): Candidate => ({
  ...characters(textUnits(snap)),
  whole: true,
  block: id,
  place,
})

function placeRemoved(
  reading: Reading,
  parents: Map<string, string[]>,
  block: Removed,
  atRemoval: Place | undefined,
): void {
  block.place = lostPlace(reading, block.id)
  if (block.place) block.up = ancestorsBefore(reading, parents, block.place.parent)
  const text = textUnits(block.snap)
  if (text.length && text.every((unit) => typeof unit.value === "string")) {
    reading.gone.push(wholeText(block, atRemoval))
  }
}

function placeBlocks(blocks: Blocks, reading: Reading, first: Map<string, ChildRef[]>): Map<string, Place> {
  readBlockLists(reading)
  // Where removed blocks stood when they went, which says whether a new block took their place.
  const atRemoval = new Map(reading.step.removed.flatMap(({ id }) => {
    const place = lostPlace(reading, id)
    return place ? [[id, place] as const] : []
  }))
  fromTheStart(reading, first)
  const { step } = reading
  step.moves = movesOf(reading)
  const parents = step.removed.length || step.moves.length ? parentsOf(blocks) : new Map<string, string[]>()
  for (const move of step.moves) {
    if (move.from) move.up = ancestorsBefore(reading, parents, move.from.parent)
  }
  for (const block of step.removed) placeRemoved(reading, parents, block, atRemoval.get(block.id))
  for (const block of step.added) {
    block.place = madePlace(reading, block.id)
    if (textUnits(block.snap).length) reading.come.push(wholeText(block, block.place))
  }
  return atRemoval
}

/** Whether a block stands where it did: siblings that came, went or moved in the same update say nothing. */
function sameSpot(at: Place, to: Place, step: Step): boolean {
  const unsettled = new Set([...churnIn(step), ...step.moves.map((move) => move.id)])
  const before = (place: Place) => place.prev.find((id) => !unsettled.has(id))
  return at.parent === to.parent && before(at) === before(to)
}

/** The candidate without the characters that have been matched. */
function rest(candidate: Candidate, matched: number[]): Candidate {
  const taken = new Set(matched)
  const keep = <T>(list: T[]): T[] => list.filter((_, i) => !taken.has(i))
  const { signature, formats, ids } = candidate
  return { ...candidate, signature: keep(signature), formats: keep(formats), ids: keep(ids) }
}

/** Formatting changed on the way from one text to the other, in the same transaction. */
function reformatted(gone: Candidate, come: Candidate, pairs: Pair[]): Mark[] {
  const unit = ({ ids, formats }: Candidate, i: number) => {
    const [client, clock] = ids[i]
    return { client, clock, value: null, attributes: formats[i] }
  }
  return marksOf(pairs.map(([from, to]) => ({ old: unit(gone, from), now: unit(come, to) })))
}

/** A new block in another's place, with its text and another kind. */
function replaces(gone: Removed, came: Added, at: Place | undefined, churned: Set<string>): boolean {
  if (!gone.place || !came.place || gone.place.parent !== came.place.parent) return false
  // A numbered list made from a bulleted one is a new block of the same flavour.
  const kind = (snap: Snap) => [entryOf(snap, "sys:flavour"), entryOf(snap, "prop:type")]
  if (isDeepStrictEqual(kind(gone.snap), kind(came.snap))) return false
  // An empty block taken away beside a new one that holds no text at all is two edits, not one conversion.
  if (!entryOf(gone.snap, "prop:text") !== !entryOf(came.snap, "prop:text")) return false
  const same = isDeepStrictEqual(textSignature(gone.snap), textSignature(came.snap))
  return same && tookPlace(gone.id, came.place, at, churned)
}

const onlyCharacters = (step: Step): boolean =>
  !step.added.length && !step.removed.length && !step.moves.length && !step.values.length

const isEmpty = (step: Step): boolean =>
  onlyCharacters(step) && !step.cuts.length && !step.puts.length && !step.marks.length

/** Typing is one transaction for each key, so steps that only touch characters are joined. */
function join(into: Step, step: Step): void {
  append(into.cuts, step.cuts)
  append(into.marks, step.marks)
  append(into.elements, step.elements)
  for (const id of spanIds(step.puts)) addSpan(into.puts, id)
}

/** Where a copied character started, and what it has been called since. */
interface Trail {
  was: UnitId[]
  /** The text it was taken from and the one it is in, where they are a block's own. */
  from?: unknown
  at?: unknown
}

/** What one transaction added and removed, which says nothing about where its other blocks stand. */
const churnIn = (step: Step): Set<string> => new Set([...step.removed, ...step.added].map((block) => block.id))

/**
 * Records one change: hand it every transaction of that change, from the document's `afterTransaction`
 * and no later, because Yjs drops deleted content straight after.
 */
export class ChangeRecorder {
  private readonly steps: Step[] = []
  private readonly copies: Copy[] = []
  private readonly replaced: [string, string][] = []
  /** By the id a copy of older text has now. */
  private readonly trails = new Map<string, Trail & { id: UnitId }>()
  private gone: Candidate[] = []
  private come: Candidate[] = []
  /** Blocks of the last transaction that moved any, which the next may be the other half of. */
  private removed: Removed[] = []
  private added: Added[] = []
  private readonly atRemoval = new Map<string, Place>()
  private readonly lists = new Map<string, ChildRef[]>()
  /** Characters the change typed: not ones it copied from text that was already there. */
  private readonly own = new Set<string>()

  add(tr: Y.Transaction): void {
    const blocks = blocksOf(tr.doc)
    const reading = readTransaction(blocks, tr, this.own)
    for (const [id, place] of placeBlocks(blocks, reading, this.lists)) this.atRemoval.set(id, place)
    if (isEmpty(reading.step)) return
    for (const id of spanIds(reading.step.puts)) this.own.add(unitKey(id))
    this.takeBack(reading)
    this.matchText(blocks, reading)
    this.matchBlocks(reading.step)
    const last = this.steps.at(-1)
    if (last && onlyCharacters(last) && onlyCharacters(reading.step)) join(last, reading.step)
    else this.steps.push(reading.step)
  }

  record(): ChangeRecord {
    const { steps, copies, replaced } = this
    return structuredClone({ version: 1, steps, copies, replaced, returned: this.returned() })
  }

  private returned(): ChangeRecord["returned"] {
    const returned: ChangeRecord["returned"] = { ids: [], was: [] }
    for (const { id, was, from, at } of this.trails.values()) {
      if (!from || from !== at) continue
      addSpan(returned.ids, id)
      for (const old of was) addSpan(returned.was, old)
    }
    return returned
  }

  /**
   * A block taken out and put back within the change, as the editor's own undo does, was never gone: its
   * characters and listings have new ids, and at most it has moved.
   */
  private takeBack({ step, gone, come }: Reading): void {
    const ends: { gone: Candidate[]; come: Candidate[] } = { gone: [], come: [] }
    const earlier = [step, ...this.steps]
    step.added = step.added.filter((came) => {
      const from = earlier.find((one) => one.removed.some((block) => block.id === came.id))
      if (!from) return true
      const [removed] = from.removed.splice(from.removed.findIndex((block) => block.id === came.id), 1)
      this.takeContent(step, removed, came, ends)
      this.relist(step, removed, came)
      return false
    })
    const back = new Set(step.added.map((block) => block.id))
    const still = (candidate: Candidate) => !candidate.whole || back.has(candidate.block)
    // Whole texts of blocks put back are not copies to be matched with anything.
    const removedNow = new Set(earlier.flatMap((one) => one.removed.map((block) => block.id)))
    this.gone = this.gone.filter((candidate) => !candidate.whole || removedNow.has(candidate.block))
    gone.splice(0, gone.length, ...gone.filter((candidate) => !candidate.whole || removedNow.has(candidate.block)))
    come.splice(0, come.length, ...come.filter(still))
    append(gone, ends.gone)
    append(come, ends.come)
  }

  /** Where the block put back is listed now, and its children. */
  private relist(step: Step, removed: Removed, came: Added): void {
    const fresh = new Map(childrenIn(came.snap).map((entry) => [entry.child, entry.ref]))
    for (const { child, ref } of childrenIn(removed.snap)) {
      const to = fresh.get(child)
      if (to) addCopy(this.copies, ref, to)
    }
    // Against where it stood when it went, which the change's earlier moves of others may have shifted.
    const [at, to] = [this.atRemoval.get(came.id), came.place]
    if (!at || !to) return
    addCopy(this.copies, at.ref, to.ref)
    // Where the change first found the block is told by this listing too, if it goes again.
    for (const entry of this.lists.get(at.parent) ?? []) if (unitKey(entry.ref) === unitKey(at.ref)) entry.ref = to.ref
    if (sameSpot(at, to, step)) return
    const { place: from, up } = removed
    if (from) step.moves.push({ id: came.id, from, up, to: { parent: to.parent, ref: to.ref } })
  }

  private takeContent(step: Step, removed: Removed, came: Added, found: Record<"gone" | "come", Candidate[]>): void {
    const ends = (went: Item[], arrived: Item[]) => {
      found.gone.push(...[endOf(went, came.id)].flatMap((end) => end ?? []))
      found.come.push(...[endOf(arrived, came.id)].flatMap((end) => end ?? []))
    }
    const renamed = takenBack(came.id, removed.snap, came.snap, { step, ends })
    step.puts = without(step.puts, renamed)
    for (const key of renamed.keys()) this.own.delete(key)
    for (const [old, fresh] of renamed.values()) this.rename(old, fresh)
  }

  /** `old` is called `fresh` now, and nothing else about it has changed. */
  private rename(old: UnitId, fresh: UnitId): void {
    addCopy(this.copies, old, fresh)
    const key = unitKey(old)
    if (this.own.has(key)) this.own.add(unitKey(fresh))
    const trail = this.trails.get(key)
    if (!trail) return
    this.trails.delete(key)
    this.trails.set(unitKey(fresh), { ...trail, id: fresh, was: [...trail.was, old] })
  }

  private matchText(blocks: Blocks, reading: Reading): void {
    // Text that has itself gone since is no place for a copy: without this, typing and deleting within one
    // change would read as text copied onto itself, or back onto where it came from.
    const removed = new Set(reading.gone.flatMap((gone) => gone.ids.map(unitKey)))
    const still = (come: Candidate) => !come.ids.some((id) => removed.has(unitKey(id)))
    this.come = this.come.filter(still)
    append(this.gone, reading.gone)
    append(this.come, reading.come.filter(still))
    const churned = churnIn(reading.step)
    // What stands unbroken is taken first, so that edited text is matched only with what is left over.
    for (const align of [unbroken, edited]) this.matchWith(align, blocks, churned, reading.step)
    this.gone = this.gone.filter((gone) => gone.ids.length).slice(-WINDOW)
    this.come = this.come.filter((come) => come.ids.length).slice(-WINDOW)
  }

  private matchWith(align: Align, blocks: Blocks, churned: Set<string>, step: Step): void {
    for (let c = 0; c < this.come.length; c++) {
      for (let g = 0; g < this.gone.length && this.come[c].ids.length; g++) {
        const [gone, come] = [this.gone[g], this.come[c]]
        if (!gone.ids.length || !shaped(blocks, gone, come, churned)) continue
        const pairs = align(gone.signature, come.signature)
        for (const [from, to] of pairs) this.link(gone.ids[from], come.ids[to], gone.of, come.of)
        append(step.marks, reformatted(gone, come, pairs))
        this.gone[g] = rest(gone, pairs.map(([from]) => from))
        this.come[c] = rest(come, pairs.map(([, to]) => to))
      }
    }
  }

  /** The character `old` is now called `fresh`, having gone from the text `from` to the text `at`. */
  private link(old: UnitId, fresh: UnitId, from: unknown, at: unknown): void {
    addCopy(this.copies, old, fresh)
    const key = unitKey(old)
    // A copy of older text is older text, and can anchor what is later taken from beside it.
    if (this.own.has(key)) return
    this.own.delete(unitKey(fresh))
    const trail = this.trails.get(key)
    this.trails.delete(key)
    const was = [...(trail?.was ?? []), old]
    this.trails.set(unitKey(fresh), { id: fresh, was, from: trail ? trail.from : from, at })
  }

  /** A change of kind is two transactions, one straight after the other: a block in and a block out. */
  private matchBlocks(step: Step): void {
    // Text written in between makes them two edits: a join, and later a split that happens to look like one.
    if (onlyCharacters(step)) {
      this.removed = []
      this.added = []
      return
    }
    const churned = churnIn(step)
    const removed = [...this.removed, ...step.removed]
    const added = [...this.added, ...step.added].filter((came) => {
      const index = removed.findIndex((gone) => replaces(gone, came, this.atRemoval.get(gone.id), churned))
      if (index < 0) return true
      this.replace(removed[index], came)
      removed.splice(index, 1)
      return false
    })
    this.removed = step.removed.filter((gone) => removed.includes(gone))
    this.added = step.added.filter((came) => added.includes(came))
  }

  private replace(gone: Removed, came: Added): void {
    this.replaced.push([gone.id, came.id])
    // The new block is where the old one was listed, so that a move made of it can still be told and undone.
    if (gone.place && came.place) addCopy(this.copies, gone.place.ref, came.place.ref)
    const fresh = new Map(childrenIn(came.snap).map((entry) => [entry.child, entry.ref]))
    for (const { child, ref } of childrenIn(gone.snap)) {
      const to = fresh.get(child)
      if (to) addCopy(this.copies, ref, to)
    }
  }
}
