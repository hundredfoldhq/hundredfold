/** Builds a change record, one transaction at a time. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import type * as Y from "yjs"
import type { Added, ChangeRecord, Copy, GoneText, Mark, Move, Place, Removed, Snap, Step, UnitId } from "./change-types.js"
import { addCopy, addSpan, append, filtered, spanIds, unitKey, unitsIn, without } from "./change-values.js"
import { BeforeWatch } from "./change-before.js"
import { marksOf, readTransaction, removedTexts, type Reading } from "./change-diff.js"
import { firstTwo, groupBy, linksIn, type Block, type Facts, type Link, type TextRun } from "./change-match.js"
import { takenBack } from "./change-readded.js"
import { tookPlace } from "./change-shape.js"
import { blocksOf, parentsOf, placeOf, type Blocks, type ChildRef } from "./change-tree.js"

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

/** A block's text, to find others that could hold the same. */
const textKey = ({ snap }: Removed | Added): [string] => [
  textUnits(snap)
    .map(({ value }) => (typeof value === "string" ? value : " "))
    .join(""),
]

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

function placeRemoved(reading: Reading, parents: Map<string, string[]>, block: Removed): void {
  block.place = lostPlace(reading, block.id)
  if (block.place) block.up = ancestorsBefore(reading, parents, block.place.parent)
}

/** Fills in where each block stood or went, and answers with where the removed ones stood when they went. */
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
  for (const block of step.removed) placeRemoved(reading, parents, block)
  for (const block of step.added) block.place = madePlace(reading, block.id)
  return atRemoval
}

/** A block's own text as something a copy may have been made from or to. */
function wholeText(snap: Snap): TextRun | undefined {
  const units = textUnits(snap)
  if (!units.length || units.some((unit) => typeof unit.value !== "string")) return undefined
  return {
    text: units.map((unit) => unit.value).join(""),
    ids: units.map((unit) => unit.id),
    formats: units.map((unit) => unit.attributes),
  }
}

const wholeBlock = ({ id, snap }: Removed | Added, place: Place | undefined): Block => ({
  id,
  snap,
  place,
  run: wholeText(snap),
})

const asSeen = (saw: Saw, block: Removed): Removed => {
  const snap = saw.get(block)
  return snap ? { ...block, snap } : block
}

const factsOf = (blocks: Blocks, { step, cuts, tails }: Reading, atRemoval: Map<string, Place>, saw: Saw): Facts => ({
  blocks,
  removed: step.removed.map((block) => wholeBlock(asSeen(saw, block), atRemoval.get(block.id))),
  added: step.added.map((block) => wholeBlock(block, block.place)),
  cuts,
  tails,
  churned: churnIn(step),
})

/** By removed block, the new block its text went to in this transaction, and the other way round. */
function partners({ removed, added }: Facts, links: Link[]) {
  const gone = new Map<string, string | undefined>()
  const came = new Map<string, string | undefined>()
  const holding = (blocks: Block[]) => new Map(blocks.map((block) => [block.run, block.id]))
  const [sources, targets] = [holding(removed), holding(added)]
  for (const { from, to } of links) {
    const source = sources.get(from)
    const target = targets.get(to)
    if (source) gone.set(source, target)
    if (target) came.set(target, source)
  }
  return { gone, came }
}

/** Whether a block stands where it did: siblings that came, went or moved in the same update say nothing. */
function sameSpot(at: Place, to: Place, step: Step): boolean {
  const unsettled = new Set([...churnIn(step), ...step.moves.map((move) => move.id)])
  const before = (place: Place) => place.prev.find((id) => !unsettled.has(id))
  return at.parent === to.parent && before(at) === before(to)
}

/** Formatting changed on the way from one text to the other, in the same transaction. */
function reformatted({ from, fromAt, to, toAt, length }: Link): Mark[] {
  const unit = ({ ids, formats }: TextRun, i: number) => {
    const [client, clock] = ids[i]
    return { client, clock, value: null, attributes: formats[i] }
  }
  return marksOf(Array.from({ length }, (_, i) => ({ old: unit(from, fromAt + i), now: unit(to, toAt + i) })))
}

/** A new block in another's place, with its text and another kind. */
function replaces(gone: Removed, came: Added, at: Place | undefined, churned: Set<string>): boolean {
  if (!gone.place || !came.place || gone.place.parent !== came.place.parent) return false
  // A numbered list made from a bulleted one is a new block of the same flavour.
  const kind = (snap: Snap) => [entryOf(snap, "sys:flavour"), entryOf(snap, "prop:type")]
  if (isDeepStrictEqual(kind(gone.snap), kind(came.snap))) return false
  // An empty block taken away beside a new one that holds no text at all is two edits, not one conversion.
  if (!entryOf(gone.snap, "prop:text") !== !entryOf(came.snap, "prop:text")) return false
  // The texts last: comparing them costs the most.
  return tookPlace(gone.id, came.place, at, churned) && sameText(gone.snap, came.snap)
}

const sameText = (a: Snap, b: Snap): boolean => isDeepStrictEqual(textSignature(a), textSignature(b))

const onlyCharacters = (step: Step): boolean =>
  !step.added.length && !step.removed.length && !step.moves.length && !step.values.length

const isEmpty = (step: Step): boolean =>
  onlyCharacters(step) && !step.cuts.length && !step.puts.length && !step.marks.length

/**
 * Typing is one transaction for each key, so steps that only touch characters are joined. One that took text out
 * is not joined with one that put text in: a step holds both only if one transaction did both, which says where
 * lost text can be.
 */
const joinable = (into: Step, step: Step): boolean =>
  onlyCharacters(into) &&
  onlyCharacters(step) &&
  !(into.cuts.length && step.puts.length) &&
  !(into.puts.length && step.cuts.length)

function join(into: Step, step: Step): void {
  into.oneAction &&= step.oneAction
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
 * Copies made by code that knows what it copied, as an undo does. A recorder given these reads none off the
 * text, so whoever gives them may fill them in until it asks for the record.
 */
export interface Stated {
  copies: Copy[]
  /**
   * Blocks put in place of others: old id, new id, all there when the transaction ends. The record keeps those
   * that are a change of kind then: the same text, in the same place, another kind.
   */
  replaced: [string, string][]
}

/** What is found out about a change after its transactions: by the step that places words that arrived late. */
export interface Completion {
  /** Copies made of words the change took out unseen. */
  copies?: Copy[]
  gone?: GoneText[]
}

/** What a transaction's caller says of it. */
export interface Adding {
  oneAction?: boolean
  unseen?: ReadonlySet<string>
  copied?: Copy[]
}

/** Snapshots of removed blocks as their remover saw them, where that is not all they held. */
type Saw = WeakMap<Removed, Snap>

/**
 * Records one change: hand it every transaction of that change, from the document's `afterTransaction`
 * and no later, because Yjs drops deleted content straight after. It watches the document from the first of
 * them, to see whether anybody else writes where the change did, so `close` it when the change is over.
 *
 * `record` and `close` may be called from anywhere, a listener or an observer included: an edit nobody has
 * been told of yet counts as somebody else's. What observers write while a transaction of the change closes is
 * not the change's.
 */
export class ChangeRecorder {
  private readonly steps: Step[] = []
  private readonly copies: Copy[] = []
  private readonly replaced: [string, string][] = []
  /** By the id a copy of older text has now. */
  private readonly trails = new Map<string, Trail & { id: UnitId }>()
  /** Blocks of the last transaction that moved any, which the next may be the other half of. */
  private removed: Removed[] = []
  private added: Added[] = []
  private readonly atRemoval = new Map<string, Place>()
  private readonly lists = new Map<string, ChildRef[]>()
  /** Characters the change typed: not ones it copied from text that was already there. */
  private readonly own = new Set<string>()
  private readonly watch = new BeforeWatch()
  /** Blocks taken out and put back, as the editor's own undo does. */
  private readonly returnedBlocks = new Set<string>()
  private closed?: ChangeRecord
  private readonly gone: GoneText[] = []
  private readonly carried: Copy[] = []
  private readonly saw: Saw = new WeakMap()

  constructor(private readonly stated?: Stated) {}

  /**
   * `oneAction` claims that the transaction holds what one thing a person did made, and nothing else. Only then
   * is a copy looked for in it. Without the claim nothing is taken for one, which at worst brings deleted text
   * back or leaves the change's own standing. It says nothing about blocks known by their id, or stated copies.
   *
   * `copied` are the copies that code made in this one transaction and says it made, such as one that carries words
   * of this change to where their block went. They are the change's own, and none is looked for.
   */
  add(tr: Y.Transaction, { oneAction = false, unseen, copied }: Adding = {}): void {
    if (this.closed) throw new Error("This change is closed")
    const blocks = blocksOf(tr.doc)
    this.watch.add(tr)
    const reading = readTransaction(blocks, tr, this.own, unseen)
    append(this.gone, removedTexts(blocks, tr))
    if (unseen?.size) this.keepSeen(reading.step, unseen)
    const atRemoval = placeBlocks(blocks, reading, this.lists)
    for (const [id, place] of atRemoval) this.atRemoval.set(id, place)
    if (isEmpty(reading.step)) return
    for (const id of spanIds(reading.step.puts)) this.own.add(unitKey(id))
    this.takeBack(reading.step)
    this.noteCopies(reading.step, () => factsOf(blocks, reading, atRemoval, this.saw), { oneAction, copied })
    this.push(reading.step)
  }

  /** The copies of one step: looked for, or said by the code that wrote it. */
  private noteCopies(step: Step, facts: () => Facts, { oneAction = false, copied }: Adding): void {
    step.oneAction = oneAction || !!this.stated || !!copied
    this.findCopies(step, facts, oneAction)
    append(this.copies, copied ?? [])
  }

  private push(step: Step): void {
    const last = this.steps.at(-1)
    if (last && joinable(last, step)) join(last, step)
    else this.steps.push(step)
  }

  /** What the writer had not seen stays in the record, and is only left out of the looking for copies. */
  private keepSeen(step: Step, unseen: ReadonlySet<string>): void {
    for (const block of step.removed) {
      this.saw.set(block, filtered(block.snap, (id, run) => (unseen.has(unitKey(id)) ? null : run)))
    }
  }

  /**
   * Adds what was found out about the change since. It leaves `stated` as it was: these are not copies the change's own
   * code said it made. A record with nothing but this is kept like any other.
   */
  complete({ copies = [], gone = [] }: Completion): void {
    if (this.closed) throw new Error("This change is closed")
    append(this.carried, copies)
    append(this.gone, gone)
  }

  /** The change as it stands, which may still be being made. */
  record(): ChangeRecord {
    if (this.closed) return structuredClone(this.closed)
    const { steps, replaced } = this
    const copies = [...this.copies, ...(this.stated?.copies ?? [])]
    const record: ChangeRecord = { version: 1, steps, copies, replaced, returned: this.returned() }
    const before = this.watch.before(steps, replaced, this.returnedBlocks)
    // Words carried on are somebody else's writing in what the change altered, so there is no putting that back as it was.
    if (before && !this.carried.length) record.before = before
    this.tell(record)
    return structuredClone(record)
  }

  /** The fields a record has only where there is something to say. */
  private tell(record: ChangeRecord): void {
    if (this.gone.length) record.gone = this.gone
    if (this.carried.length) record.carried = this.carried
    if (this.stated) record.stated = true
  }

  /** The change is over: answers with its record, and stops watching the document. */
  close(): ChangeRecord {
    this.closed ??= this.record()
    this.watch.stop()
    return this.record()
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
  private takeBack(step: Step): void {
    const earlier = [step, ...this.steps]
    step.added = step.added.filter((came) => {
      const from = earlier.find((one) => one.removed.some((block) => block.id === came.id))
      if (!from) return true
      const [removed] = from.removed.splice(from.removed.findIndex((block) => block.id === came.id), 1)
      this.returnedBlocks.add(came.id)
      this.takeContent(step, removed, came)
      this.relist(step, removed, came)
      return false
    })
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

  private takeContent(step: Step, removed: Removed, came: Added): void {
    const renamed = takenBack(came.id, removed.snap, came.snap, step)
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

  private findCopies(step: Step, facts: () => Facts, oneAction: boolean): void {
    // Stated copies need no looking for, only which stated blocks are still a change of kind.
    if (this.stated) return this.matchStated(step, this.stated.replaced)
    if (oneAction) return this.match(step, facts())
    // Nor can it be half of a change of kind with the transaction before.
    this.forgetHalves()
  }

  private matchStated(step: Step, replaced: [string, string][]): void {
    const removed = new Map(step.removed.map((block) => [block.id, block]))
    const added = new Map(step.added.map((block) => [block.id, block]))
    const churned = churnIn(step)
    for (const [old, fresh] of replaced) {
      const [gone, came] = [removed.get(old), added.get(fresh)]
      if (!gone || !came || !replaces(gone, came, this.atRemoval.get(old), churned)) continue
      this.replace(gone, came)
      // The one text is the other, whatever wrote its characters: turning the block back keeps it.
      this.linkWhole(gone, came)
    }
  }

  /** What one transaction copied. Nothing left over is carried to the next, but for a change of kind. */
  private match(step: Step, facts: Facts): void {
    const links = linksIn(facts)
    for (const link of links) {
      const { from, fromAt, to, toAt, length } = link
      for (let i = 0; i < length; i++) this.link(from.ids[fromAt + i], to.ids[toAt + i], from.of, to.of)
      append(step.marks, reformatted(link))
    }
    this.matchKinds(step, facts, links)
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

  /**
   * A change of kind can be two transactions, one straight after the other: a block in and a block out, with the
   * same text in the same place. Where more than one block fits, none is taken.
   */
  private matchKinds(step: Step, facts: Facts, links: Link[]): void {
    // Text written in between makes them two edits: a join, and later a split that happens to look like one.
    if (onlyCharacters(step)) return this.forgetHalves()
    const went = partners(facts, links)
    const removed = [...this.removed, ...step.removed]
    const added = [...this.added, ...step.added]
    // A block whose text this transaction took elsewhere is not half of another change.
    const free = (map: Map<string, string | undefined>, id: string, other: string) =>
      !map.has(id) || map.get(id) === other
    const fits = (gone: Removed, came: Added) =>
      free(went.gone, gone.id, came.id) &&
      free(went.came, came.id, gone.id) &&
      replaces(asSeen(this.saw, gone), came, this.atRemoval.get(gone.id), facts.churned)
    // Only blocks with the same text can be the two halves.
    const goneKey = (gone: Removed) => textKey(asSeen(this.saw, gone))
    const [gones, cames] = [groupBy(removed, goneKey), groupBy(added, textKey)]
    const alike = <T>(groups: Map<string, T[]>, [key]: [string]): T[] => groups.get(key) ?? []
    for (const gone of removed) {
      const [came, another] = firstTwo(alike(cames, goneKey(gone)), (one) => fits(gone, one))
      if (!came || another || firstTwo(alike(gones, textKey(came)), (one) => fits(one, came)).length > 1) continue
      this.replace(gone, came)
      if (this.removed.includes(gone) || this.added.includes(came)) this.linkWhole(gone, came)
    }
    const paired = new Set(this.replaced.flat())
    this.removed = step.removed.filter((gone) => !paired.has(gone.id) && !went.gone.has(gone.id))
    this.added = step.added.filter((came) => !paired.has(came.id) && !went.came.has(came.id))
  }

  private forgetHalves(): void {
    this.removed = []
    this.added = []
  }

  private linkWhole(gone: Removed, came: Added): void {
    const now = textUnits(came.snap)
    textUnits(asSeen(this.saw, gone).snap).forEach((unit, i) => this.link(unit.id, now[i].id, undefined, undefined))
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
