/** Builds a change record, one transaction at a time. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import type * as Y from "yjs"
import type { Added, ChangeRecord, Copy, Move, Place, Removed, Snap, Step, UnitId } from "./change-types.js"
import { addCopy, addSpan, spanIds, unitKey, unitsIn } from "./change-values.js"
import { readTransaction, signatureOf, type Candidate, type Reading } from "./change-diff.js"
import {
  blocksOf,
  childList,
  childRefs,
  isWithin,
  parentsOf,
  placeOf,
  type Blocks,
  type ChildRef,
} from "./change-tree.js"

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

const textSignature = (snap: Snap): string[] =>
  textUnits(snap).map((unit) => signatureOf(unit.value, unit.attributes))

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

const wholeText = ({ id, snap }: Removed | Added, place: Place | undefined): Candidate => ({
  signature: textSignature(snap),
  ids: textUnits(snap).map((unit) => unit.id),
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

/** Split, clone and join copy text: the end of one text, or a whole block's, turns up as another's. */
function copied(gone: Candidate, come: Candidate): boolean {
  if (!gone.whole && !come.whole) return false
  const from = gone.signature.length - come.signature.length
  if (from < 0 || (from > 0 && (gone.whole || !come.whole))) return false
  return come.signature.every((unit, i) => unit === gone.signature[from + i])
}

/** The new block went in just before the old one, or into the gap the old one left. */
function tookPlace(gone: string, place: Place, at: Place | undefined): boolean {
  if (place.next[0] === gone) return true
  return !!at && at.parent === place.parent && at.prev[0] === place.prev[0] && at.next[0] === place.next[0]
}

/** A join appends to the last block inside the one before, a split puts the new one directly after. */
function follows(blocks: Blocks, place: Place, whole: string, other: string, joined: boolean): boolean {
  // Edits made at once can leave a block listed twice, and so among its own earlier siblings.
  const before = place.prev.find((id) => id !== whole)
  if (!before) return place.parent === other
  return joined ? isWithin(blocks, other, before) : before === other
}

/**
 * Whether the two ends of a copy stand as the editor leaves them: a split puts the new block right after the
 * old one or first inside it, a join takes the block that follows or is first inside, and a change of kind
 * puts one block in another's place. Text that only happens to be the same is left where it is.
 */
function shaped(blocks: Blocks, gone: Candidate, come: Candidate): boolean {
  if (gone.whole && come.whole) return !!come.place && tookPlace(gone.block, come.place, gone.place)
  const whole = gone.whole ? gone : come
  const other = gone.whole ? come.block : gone.block
  const place = gone.whole ? gone.place : (come.place ?? listing(blocks, come.block))
  return !!place && follows(blocks, place, whole.block, other, gone.whole)
}

/** Where a block stands that was listed before it was there, as one brought back after edits made at once. */
function listing(blocks: Blocks, id: string): Place | undefined {
  const parent = parentsOf(blocks).get(id)?.[0]
  if (!parent) return undefined
  const refs = childRefs(childList(blocks, parent) as never)
  return placeOf(parent, refs, refs.findIndex((entry) => entry.child === id))
}

/** A new block in another's place, with its text and another kind. */
function replaces(gone: Removed, came: Added, at: Place | undefined): boolean {
  if (!gone.place || !came.place || gone.place.parent !== came.place.parent) return false
  // A numbered list made from a bulleted one is a new block of the same flavour.
  const kind = (snap: Snap) => [entryOf(snap, "sys:flavour"), entryOf(snap, "prop:type")]
  if (isDeepStrictEqual(kind(gone.snap), kind(came.snap))) return false
  // An empty block taken away beside a new one that holds no text at all is two edits, not one conversion.
  if (!entryOf(gone.snap, "prop:text") !== !entryOf(came.snap, "prop:text")) return false
  return isDeepStrictEqual(textSignature(gone.snap), textSignature(came.snap)) && tookPlace(gone.id, came.place, at)
}

const onlyCharacters = (step: Step): boolean =>
  !step.added.length && !step.removed.length && !step.moves.length && !step.values.length

const isEmpty = (step: Step): boolean =>
  onlyCharacters(step) && !step.cuts.length && !step.puts.length && !step.marks.length

/** Typing is one transaction for each key, so steps that only touch characters are joined. */
function join(into: Step, step: Step): void {
  into.cuts.push(...step.cuts)
  into.marks.push(...step.marks)
  into.elements.push(...step.elements)
  for (const id of spanIds(step.puts)) addSpan(into.puts, id)
}

/** Where a copied character started, and what it has been called since. */
interface Trail {
  was: UnitId[]
  from?: Candidate["of"]
  at?: Candidate["of"]
}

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

  private matchText(blocks: Blocks, reading: Reading): void {
    // Text that has itself gone since is no place for a copy: without this, typing and deleting within one
    // change would read as text copied onto itself, or back onto where it came from.
    const removed = new Set(reading.gone.flatMap((gone) => gone.ids.map(unitKey)))
    this.come = this.come.filter((come) => !come.ids.some((id) => removed.has(unitKey(id))))
    this.gone.push(...reading.gone)
    this.come.push(...reading.come.filter((come) => !come.ids.some((id) => removed.has(unitKey(id)))))
    this.come = this.come.filter((come) => {
      const index = this.gone.findIndex((gone) => copied(gone, come) && shaped(blocks, gone, come))
      if (index < 0) return true
      this.link(this.gone[index], come)
      this.gone.splice(index, 1)
      return false
    })
    this.gone = this.gone.slice(-WINDOW)
    this.come = this.come.slice(-WINDOW)
  }

  private link(gone: Candidate, come: Candidate): void {
    const offset = gone.ids.length - come.ids.length
    come.ids.forEach((id: UnitId, i) => {
      const old = gone.ids[offset + i]
      addCopy(this.copies, old, id)
      const key = unitKey(old)
      // A copy of older text is older text, and can anchor what is later taken from beside it.
      if (this.own.has(key)) return
      this.own.delete(unitKey(id))
      const trail = this.trails.get(key)
      this.trails.delete(key)
      const was = [...(trail?.was ?? []), old]
      this.trails.set(unitKey(id), { id, was, from: trail ? trail.from : gone.of, at: come.of })
    })
  }

  /** A change of kind is two transactions, one after the other: a block in and a block out. */
  private matchBlocks(step: Step): void {
    if (onlyCharacters(step)) return
    const removed = [...this.removed, ...step.removed]
    const added = [...this.added, ...step.added].filter((came) => {
      const index = removed.findIndex((gone) => replaces(gone, came, this.atRemoval.get(gone.id)))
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
    const fresh = new Map(childrenIn(came.snap).map((entry) => [entry.child, entry.ref]))
    for (const { child, ref } of childrenIn(gone.snap)) {
      const to = fresh.get(child)
      if (to) addCopy(this.copies, ref, to)
    }
  }
}
