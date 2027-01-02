/** Builds a change record, one transaction at a time. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Added, ChangeRecord, Copy, GoneText, Mark, Move, Place, Removed, Run, Snap, Span, Step, Twins, UnitId } from "./change-types.js"
import { addCopy, addSpan, append, filtered, unitKey, unitsIn, without } from "./change-values.js"
import { BeforeWatch } from "./change-before.js"
import { marksOf, readTransaction, removedTexts, type Gone, type Reading } from "./change-diff.js"
import { firstTwo, linksIn, segments, type Block, type Facts, type Link, type Part, type TextRun } from "./change-match.js"
import { takenBack, type Renamed } from "./change-readded.js"
import { inPlace, tookPlace } from "./change-shape.js"
import { ChildList } from "./change-list.js"
import { blocksOf, parentsRead, placeOf, type Blocks, type ChildRef, type Parents } from "./change-tree.js"
import { OutOfWork, spend, within } from "./change-work.js"
import { IdRanges } from "./id-ranges.js"

export function entryOf(snap: Snap, key: string): Snap | undefined {
  return snap.kind === "map" ? snap.entries.find(([name]) => name === key)?.[1] : undefined
}

export function childrenIn(snap: Snap): ChildRef[] {
  const list = entryOf(snap, "sys:children")
  return list ? unitsIn(list).map((unit) => ({ child: jsonOf(unit.value) as string, ref: unit.id })) : []
}

const jsonOf = (value: string | Snap | undefined): unknown =>
  typeof value === "object" && value.kind === "json" ? value.value : value

/** The runs of a block's own text. */
function textRuns(snap: Snap): Run[] {
  const text = entryOf(snap, "prop:text")
  return text?.kind === "text" || text?.kind === "list" ? text.runs : []
}

/** A block's text, to find others that could hold the same. One with no text at all is not one with empty text. */
const textKey = ({ snap }: Removed | Added): string =>
  (entryOf(snap, "prop:text") ? "text " : "none ") +
  textRuns(snap)
    .map(([, , items]) => (typeof items === "string" ? items : " ".repeat(items.length)))
    .join("")

/**
 * The characters with their formatting, to tell whether two texts are the same: characters formatted alike in one
 * piece, however many writers they are of, and whatever else there is one by one.
 */
function textSignature(snap: Snap): unknown[] {
  const signature: [value: string | Snap, attributes: Record<string, unknown>][] = []
  for (const [, , items, attributes = {}] of textRuns(snap)) {
    if (typeof items !== "string") {
      for (const item of items) signature.push([item, attributes])
      continue
    }
    const last = signature.at(-1)
    if (last && typeof last[0] === "string" && isDeepStrictEqual(last[1], attributes)) last[0] += items
    else signature.push([items, attributes])
  }
  return signature
}

/** The ids of a block's own text, whatever is in it, with their formatting. */
const textParts = (snap: Snap): Part[] =>
  textRuns(snap).map(([client, clock, items, attributes]) => [client, clock, items.length, attributes ?? {}])

/** The child lists of blocks that came or went count as references made or lost. */
function readBlockLists(reading: Reading): void {
  for (const { id, snap } of reading.step.removed) {
    const entries = childrenIn(snap)
    const before = ChildList.of(entries)
    reading.lists.set(id, before)
    entries.forEach((ref, index) => reading.lost.set(ref.child, { parent: id, before, index }))
  }
  for (const { id, snap } of reading.step.added) {
    const entries = childrenIn(snap)
    const after = ChildList.of(entries)
    entries.forEach((ref, index) => reading.made.set(ref.child, { parent: id, after, index }))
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
function ancestorsBefore(reading: Reading, parents: Parents, from: string): string[] {
  const up = new Set<string>()
  let current = from
  for (;;) {
    const next = reading.lost.get(current)?.parent ?? (reading.made.has(current) ? undefined : parents(current))
    if (!next || next === from || up.has(next)) return [...up]
    up.add(next)
    // Kept for each block, which for blocks deep in one another is the square of their depth.
    if (up.size % 16 === 0) spend()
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
    moves.push({ id, from: lostPlace(reading, id), to: to && { parent: to.parent, ref: to.after.at(to.index).ref } })
  }
  return moves
}

/**
 * A block's old place is among the siblings it had before the change, not those left by the change's earlier
 * transactions. `first` keeps each child list as the change first found it.
 */
function fromTheStart(reading: Reading, first: Map<string, ChildList>): void {
  for (const [parent, list] of reading.lists) if (!first.has(parent)) first.set(parent, list)
  for (const [id, gone] of reading.lost) {
    const before = first.get(gone.parent) as ChildList
    if (before === gone.before) continue
    const index = before.indexOf(gone.before.at(gone.index).ref)
    if (index !== undefined) reading.lost.set(id, { parent: gone.parent, before, index })
  }
}

/** Where a removed block stood when it went, and by what that was found. */
interface Went {
  lost: Gone
  place: Place
}

function placeRemoved(reading: Reading, parents: Parents, block: Removed, went?: Went): void {
  // Worked out again only where the change's earlier transactions altered what stood around it.
  block.place = went && went.lost === reading.lost.get(block.id) ? went.place : lostPlace(reading, block.id)
  if (block.place) block.up = ancestorsBefore(reading, parents, block.place.parent)
}

/** Fills in where each block stood or went, and answers with where the removed ones stood when they went. */
function placeBlocks(blocks: Blocks, reading: Reading, first: Map<string, ChildList>): Map<string, Place> {
  readBlockLists(reading)
  // Where removed blocks stood when they went, which says whether a new block took their place.
  const went = new Map(reading.step.removed.flatMap(({ id }) => {
    const lost = reading.lost.get(id)
    return lost ? [[id, { lost, place: placeOf(lost.parent, lost.before, lost.index) }] as const] : []
  }))
  fromTheStart(reading, first)
  const { step } = reading
  step.moves = movesOf(reading)
  const parents = parentsRead(blocks)
  for (const move of step.moves) {
    if (move.from) move.up = ancestorsBefore(reading, parents, move.from.parent)
  }
  for (const block of step.removed) placeRemoved(reading, parents, block, went.get(block.id))
  for (const block of step.added) block.place = madePlace(reading, block.id)
  return new Map(Array.from(went, ([id, { place }]) => [id, place]))
}

/** A block's own text as something a copy may have been made from or to. */
function wholeText(snap: Snap): TextRun | undefined {
  const runs = textRuns(snap)
  if (!runs.length || runs.some(([, , items]) => typeof items !== "string")) return undefined
  return { text: runs.map(([, , items]) => items as string).join(""), parts: textParts(snap) }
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

/**
 * A copy is made from what was cut or removed, into what was added or put at an end. A change with nothing of the one
 * or of the other has none to look for, and a large one is not read for it.
 */
function factsIf(blocks: Blocks, reading: Reading, atRemoval: Map<string, Place>, saw: Saw): () => Facts | undefined {
  const { step, cuts, tails } = reading
  const from = cuts.size > 0 || step.removed.length > 0
  const to = tails.size > 0 || step.added.length > 0
  return () => (from && to ? factsOf(blocks, reading, atRemoval, saw) : undefined)
}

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
function sameSpot(at: Place, to: Place, unsettled: Set<string>): boolean {
  const before = (place: Place) => place.prev.find((id) => !unsettled.has(id))
  return at.parent === to.parent && before(at) === before(to)
}

/** Formatting changed on the way from one text to the other, in the same transaction. */
function reformatted(link: Link): Mark[] {
  return marksOf(
    Array.from(segments(link), ({ fresh: [client, clock], length, before, after }) => ({
      old: { attributes: before },
      now: { client, clock, attributes: after },
      length,
    })),
  )
}

/** What two blocks must differ in for one to be the other changed to another kind. */
const kindSnaps = (snap: Snap) => [entryOf(snap, "sys:flavour"), entryOf(snap, "prop:type")]

/** A new block in another's place, with its text and another kind. */
function replaces(gone: Removed, came: Added, at: Place | undefined, churned: Set<string>): boolean {
  if (!gone.place || !came.place || gone.place.parent !== came.place.parent) return false
  // A numbered list made from a bulleted one is a new block of the same flavour.
  if (isDeepStrictEqual(kindSnaps(gone.snap), kindSnaps(came.snap))) return false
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
  for (const [client, clock, length] of step.puts) addSpan(into.puts, [client, clock], length)
}

/** Where a copied character started, and what it has been called since. */
interface Trail {
  was: UnitId[]
  /** The text it was taken from and the one it is in, where they are a block's own. */
  from?: unknown
  at?: unknown
}

/** A stretch of characters copied, or called by new ids, which says where each of them has been. */
interface Relink {
  old: UnitId
  fresh: UnitId
  length: number
  /** The texts, of a copy made from a text into one. */
  from?: unknown
  at?: unknown
  /** Called by another id and no more: that says nothing unless it had been copied before. */
  renamed?: boolean
}

/** What one walk over the blocks put back has to hand. */
interface TakingBack {
  step: Step
  /** Blocks of the step that stand nowhere firm: what came, went or moved. */
  unsettled: Set<string>
  /** What was there all along, under new ids. */
  renamed: Renamed[]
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
  moved?: Copy[][]
  same?: Copy[]
  forwarded?: Span[]
  twins?: Twins[]
}

/** What a transaction's caller says of it. */
export interface Adding {
  oneAction?: boolean
  unseen?: ReadonlySet<string>
  copied?: Copy[]
}

/**
 * The record of a change is not to be had: recording it would have taken too much, or it would have been wrong.
 * Nothing of it is kept, so that no half of a change is ever undone.
 */
export class NotRecorded extends Error {
  override name = "NotRecorded"
}

/**
 * `work` is what one transaction may take to record (`change-work.ts`), and `size` what one change may hold: all that
 * is done with a record afterwards takes as long as it is large.
 */
export interface Limits {
  work: number
  size: number
}

export const LIMITS: Limits = { work: 150_000, size: 250_000 }
export const UNLIMITED: Limits = { work: Infinity, size: Infinity }

const emptyRecord = (): ChangeRecord =>
  ({ version: 1, steps: [], copies: [], replaced: [], returned: { ids: [], was: [] } })

/** What a transaction wrote and deleted, in items, a long one counting for what it holds. */
function sizeOf(tr: Y.Transaction): number {
  let size = 0
  const count = ({ length }: { length: number }) => void (size += 1 + (length >> 6))
  for (const [client, end] of tr.afterState) {
    const from = tr.beforeState.get(client) ?? 0
    if (end <= from) continue
    const structs = tr.doc.store.clients.get(client)!
    for (let i = Y.findIndexSS(structs, from); i < structs.length; i++) count(structs[i])
  }
  Y.iterateDeletedStructs(tr, tr.deleteSet, count)
  return size
}

/**
 * Whether Yjs has already joined something `tr` wrote or deleted to what stands beside it, which it can do where `tr`
 * was written while an earlier transaction was still being finished. What it joined cannot be told apart again.
 */
function joinedAlready(tr: Y.Transaction): boolean {
  const { doc, beforeState, afterState, deleteSet } = tr
  if (doc._transactionCleanups.indexOf(tr) < 1) return false
  const within = (client: number, clock: number): boolean =>
    clock < Y.getState(doc.store, client) && Y.getItem(doc.store, Y.createID(client, clock)).id.clock !== clock
  const wrote = [...afterState].some(([client, end]) => {
    const from = beforeState.get(client) ?? 0
    return end > from && (within(client, from) || within(client, end))
  })
  return wrote || [...deleteSet.clients].some(([client, ranges]) =>
    ranges.some(({ clock, len }) => within(client, clock) || within(client, clock + len)))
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
  /** The blocks named in `replaced`. */
  private readonly paired = new Set<string>()
  /**
   * The copies of older text, in the order they were made. `trails` is read off them only where some copy could have
   * come back to the text it was taken from: it takes something for each character, which a large paste has too many of.
   */
  private readonly relinks: Relink[] = []
  private relinked = 0
  private readonly sources = new Set<unknown>()
  private cameBack = false
  /** By the id a copy of older text has now. */
  private readonly trails = new Map<string, Trail & { id: UnitId }>()
  /** Blocks of the last transaction that moved any, which the next may be the other half of. */
  private removed: Removed[] = []
  private added: Added[] = []
  private readonly atRemoval = new Map<string, Place>()
  private readonly lists = new Map<string, ChildList>()
  /** Characters the change typed: not ones it copied from text that was already there. */
  private readonly own = new IdRanges()
  private readonly watch = new BeforeWatch()
  /** Blocks taken out and put back, as the editor's own undo does. */
  private readonly returnedBlocks = new Set<string>()
  private closed?: ChangeRecord
  private readonly gone: GoneText[] = []
  private readonly carried: Copy[] = []
  private readonly moved: Copy[][] = []
  private readonly same: Copy[] = []
  private readonly forwarded: Span[] = []
  private readonly twins: Twins[] = []
  private readonly saw: Saw = new WeakMap()
  private size = 0
  /** Why there is no record of this change, if there is none. */
  private lost?: string

  constructor(
    private readonly stated?: Stated,
    private readonly limits: Limits = LIMITS,
  ) {}

  /**
   * `oneAction` claims that the transaction holds what one thing a person did made, and nothing else. Only then
   * is a copy looked for in it. Without the claim nothing is taken for one, which at worst brings deleted text
   * back or leaves the change's own standing. It says nothing about blocks known by their id, or stated copies.
   *
   * `copied` are the copies that code made in this one transaction and says it made, such as one that carries words
   * of this change to where their block went. They are the change's own, and none is looked for.
   */
  add(tr: Y.Transaction, adding: Adding = {}): void {
    if (this.lost) throw new NotRecorded(this.lost)
    if (this.closed) throw new Error("This change is closed")
    // Asked first: it is about what Yjs is doing now, and a record of it would be of something else.
    if (joinedAlready(tr)) this.giveUp("It was written while an earlier write was still being finished")
    try {
      within(this.limits.work, () => {
        const size = sizeOf(tr)
        spend(size)
        if ((this.size += size) > this.limits.size) throw new OutOfWork()
        this.take(tr, adding)
      })
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error
      this.giveUp("It is too large to record")
    }
  }

  /** What was recorded of the change goes, all of it. Throws `NotRecorded`. */
  private giveUp(why: string): never {
    this.lost = why
    this.watch.stop()
    for (const list of [this.steps, this.copies, this.replaced, this.relinks, this.gone, this.carried, this.moved, this.same, this.forwarded, this.twins, this.removed, this.added]) {
      list.length = 0
    }
    for (const held of [this.paired, this.sources, this.trails, this.atRemoval, this.lists, this.returnedBlocks]) {
      held.clear()
    }
    throw new NotRecorded(why)
  }

  private take(tr: Y.Transaction, { oneAction = false, unseen, copied }: Adding): void {
    const blocks = blocksOf(tr.doc)
    this.watch.add(tr)
    const reading = readTransaction(blocks, tr, this.own, unseen)
    append(this.gone, removedTexts(blocks, tr))
    if (unseen?.size) this.keepSeen(reading.step, unseen)
    const atRemoval = placeBlocks(blocks, reading, this.lists)
    for (const [id, place] of atRemoval) this.atRemoval.set(id, place)
    if (isEmpty(reading.step)) return
    for (const [client, clock, length] of reading.step.puts) this.own.add([client, clock], length)
    this.takeBack(reading.step)
    this.noteCopies(reading.step, factsIf(blocks, reading, atRemoval, this.saw), { oneAction, copied })
    this.push(reading.step)
  }

  /** The copies of one step: looked for, or said by the code that wrote it. */
  private noteCopies(step: Step, facts: () => Facts | undefined, { oneAction = false, copied }: Adding): void {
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
  complete({ copies = [], gone = [], moved = [], same = [], forwarded = [], twins = [] }: Completion): void {
    if (this.lost) return
    if (this.closed) throw new Error("This change is closed")
    append(this.carried, copies)
    append(this.gone, gone)
    append(this.moved, moved)
    append(this.same, same)
    append(this.forwarded, forwarded)
    append(this.twins, twins)
  }

  /** The change as it stands, which may still be being made. Empty for one that was not recorded. */
  record(): ChangeRecord {
    return structuredClone(this.standing())
  }

  /**
   * The same, sharing what this holds, for a reader that is done with it before the recorder is given anything more:
   * never to be altered or kept. Copying a large record takes longer than making it.
   */
  standing(): ChangeRecord {
    if (this.lost) return emptyRecord()
    return this.closed ?? this.asItStands()
  }

  private asItStands(): ChangeRecord {
    const { steps, replaced } = this
    const copies = [...this.copies, ...(this.stated?.copies ?? [])]
    const record: ChangeRecord = { version: 1, steps, copies, replaced, returned: this.returned() }
    const before = this.watch.before(steps, replaced, this.returnedBlocks)
    // Words carried on are somebody else's writing in what the change altered, so there is no putting that back as it was.
    if (before && !this.carried.length) record.before = before
    this.tell(record)
    return record
  }

  /** The fields a record has only where there is something to say. */
  private tell(record: ChangeRecord): void {
    if (this.gone.length) record.gone = this.gone
    if (this.carried.length) record.carried = this.carried
    if (this.moved.length) record.moved = this.moved
    if (this.same.length) record.same = this.same
    if (this.forwarded.length) record.forwarded = this.forwarded
    if (this.twins.length) record.twins = this.twins
    if (this.stated) record.stated = true
  }

  /**
   * The change is over: answers with its record, and stops watching the document. The first to close it is handed the
   * record itself, which a large change takes long to copy. Ask `record` for it first if it is to be altered.
   */
  close(): ChangeRecord {
    if (this.closed || this.lost) return this.record()
    this.closed = this.asItStands()
    this.watch.stop()
    return this.closed
  }

  private trace(relink: Relink): void {
    // Each of its characters is followed by itself.
    spend(relink.length >> 3)
    this.relinks.push(relink)
    if (relink.from) this.sources.add(relink.from)
    if (relink.at && this.sources.has(relink.at)) this.cameBack = true
  }

  /** Brings `trails` up to date with `relinks`. */
  private follow(): void {
    for (; this.relinked < this.relinks.length; this.relinked++) {
      const relink = this.relinks[this.relinked]
      const { old: [client, clock], fresh: [toClient, toClock] } = relink
      for (let i = 0; i < relink.length; i++) this.followOne([client, clock + i], [toClient, toClock + i], relink)
    }
  }

  private followOne(old: UnitId, fresh: UnitId, { from, at, renamed }: Relink): void {
    const key = unitKey(old)
    const trail = this.trails.get(key)
    if (renamed && !trail) return
    this.trails.delete(key)
    const was = [...(trail?.was ?? []), old]
    const moved = renamed ? (trail as Trail) : { from: trail ? trail.from : from, at }
    this.trails.set(unitKey(fresh), { ...moved, id: fresh, was })
  }

  private returned(): ChangeRecord["returned"] {
    const returned: ChangeRecord["returned"] = { ids: [], was: [] }
    if (!this.cameBack) return returned
    this.follow()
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
    if (!step.added.length) return
    // Where each block was first taken out. Looked up once, so that many put back take no longer each.
    const went = new Map<string, { from: Step; removed: Removed }>()
    for (const from of [step, ...this.steps]) {
      for (const removed of from.removed) if (!went.has(removed.id)) went.set(removed.id, { from, removed })
    }
    if (!step.added.some((came) => went.has(came.id))) return
    const unsettled = new Set([...churnIn(step), ...step.moves.map((move) => move.id)])
    const taking: TakingBack = { step, unsettled, renamed: [] }
    const taken = new Map<Step, Set<Removed>>()
    step.added = step.added.filter((came) => {
      const found = went.get(came.id)
      if (!found) return true
      const { from, removed } = found
      taken.set(from, (taken.get(from) ?? new Set()).add(removed))
      this.returnedBlocks.add(came.id)
      this.takeContent(taking, removed, came)
      this.relist(taking, removed, came)
      return false
    })
    for (const [from, blocks] of taken) from.removed = from.removed.filter((block) => !blocks.has(block))
    step.puts = without(step.puts, this.keepOwn(taking.renamed))
  }

  /** Where the block put back is listed now, and its children. */
  private relist(taking: TakingBack, removed: Removed, came: Added): void {
    const fresh = new Map(childrenIn(came.snap).map((entry) => [entry.child, entry.ref]))
    for (const { child, ref } of childrenIn(removed.snap)) {
      const to = fresh.get(child)
      if (to) addCopy(this.copies, ref, to)
    }
    // Against where it stood when it went, which the change's earlier moves of others may have shifted.
    const [at, to] = [this.atRemoval.get(came.id), came.place]
    if (!at || !to) return
    addCopy(this.copies, at.ref, to.ref)
    this.listedAs(at, to.ref)
    if (sameSpot(at, to, taking.unsettled)) return
    const { place: from, up } = removed
    if (!from) return
    taking.step.moves.push({ id: came.id, from, up, to: { parent: to.parent, ref: to.ref } })
    taking.unsettled.add(came.id)
  }

  /** Where the change first found the block is told by its new listing too, if it goes again. */
  private listedAs(at: Place, ref: UnitId): void {
    this.lists.get(at.parent)?.rename(at.ref, ref)
  }

  private takeContent({ step, renamed }: TakingBack, removed: Removed, came: Added): void {
    for (const one of takenBack(came.id, removed.snap, came.snap, step)) {
      renamed.push(one)
      const [old, fresh, length] = one
      addCopy(this.copies, old, fresh, length)
      this.trace({ old, fresh, length, renamed: true })
    }
  }

  /**
   * What the change typed is its own under the new ids too, and what it did not type is not. Done for all that was
   * put back at once: ids added in among others are put in order when next asked for, which is not for each block.
   * Answers with the new ids.
   */
  private keepOwn(renamed: Renamed[]): IdRanges {
    const fresh = new IdRanges()
    for (const [, id, length] of renamed) {
      this.own.remove(id, length)
      fresh.add(id, length)
    }
    const typed = renamed.flatMap(([old, [client, clock], length]) =>
      this.own.within(old, length).map(([from, to]): Span => [client, clock + from - old[1], to - from]),
    )
    for (const [client, clock, length] of typed) this.own.add([client, clock], length)
    return fresh
  }

  private findCopies(step: Step, facts: () => Facts | undefined, oneAction: boolean): void {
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
  private match(step: Step, facts: Facts | undefined): void {
    const links = facts ? linksIn(facts) : []
    for (const link of links) {
      for (const { old, fresh, length } of segments(link)) this.link(old, fresh, length, link.from.of, link.to.of)
      append(step.marks, reformatted(link))
    }
    this.matchKinds(step, links, facts)
  }

  /** The `length` characters from `old` on are now called from `fresh` on, gone from the text `from` to `at`. */
  private link(old: UnitId, fresh: UnitId, length: number, from: unknown, at: unknown): void {
    addCopy(this.copies, old, fresh, length)
    // A copy of older text is older text, and can anchor what is later taken from beside it.
    for (const [start, end] of this.own.without(old, length)) {
      const copy: UnitId = [fresh[0], fresh[1] + start - old[1]]
      this.own.remove(copy, end - start)
      this.trace({ old: [old[0], start], fresh: copy, length: end - start, from, at })
    }
  }

  /**
   * A change of kind can be two transactions, one straight after the other: a block in and a block out, with the
   * same text in the same place. Where more than one block fits, none is taken.
   */
  private matchKinds(step: Step, links: Link[], facts?: Facts): void {
    // Text written in between makes them two edits: a join, and later a split that happens to look like one.
    if (onlyCharacters(step)) return this.forgetHalves()
    const went = facts ? partners(facts, links) : { gone: new Map(), came: new Map() }
    const churned = churnIn(step)
    const removed = [...this.removed, ...step.removed]
    const added = [...this.added, ...step.added]
    const before = { removed: new Set(this.removed), added: new Set(this.added) }
    // A block whose text this transaction took elsewhere is not half of another change.
    const free = (map: Map<string, string | undefined>, id: string, other: string) =>
      !map.has(id) || map.get(id) === other
    const fits = (gone: Removed, came: Added) =>
      free(went.gone, gone.id, came.id) &&
      free(went.came, came.id, gone.id) &&
      replaces(asSeen(this.saw, gone), came, this.atRemoval.get(gone.id), churned)
    const near = this.halves(removed, added, churned)
    // Nothing to be a half with: a large removal, or a large paste, is not gone through.
    for (const gone of added.length ? removed : []) {
      const [came, another] = firstTwo(near.cames(gone), (one) => fits(gone, one))
      if (!came || another || firstTwo(near.gones(came), (one) => fits(one, came)).length > 1) continue
      this.replace(gone, came)
      if (before.removed.has(gone) || before.added.has(came)) this.linkWhole(gone, came)
    }
    this.removed = step.removed.filter((gone) => !this.paired.has(gone.id) && !went.gone.has(gone.id))
    this.added = step.added.filter((came) => !this.paired.has(came.id) && !went.came.has(came.id))
  }

  /** Which of the blocks that went and came could be the two halves: those with the same text, in the same place. */
  private halves(removed: Removed[], added: Added[], churned: Set<string>) {
    const kind = ({ snap }: Removed | Added) => JSON.stringify(kindSnaps(snap))
    return inPlace(
      added.length ? removed : [],
      removed.length ? added : [],
      churned,
      (gone) => {
        const seen = asSeen(this.saw, gone)
        return { id: gone.id, keys: [textKey(seen)], kind: kind(seen), at: this.atRemoval.get(gone.id) }
      },
      (came) => ({ key: textKey(came), kind: kind(came), place: came.place }),
    )
  }

  private forgetHalves(): void {
    this.removed = []
    this.added = []
  }

  private linkWhole(gone: Removed, came: Added): void {
    const from = { text: "", parts: textParts(asSeen(this.saw, gone).snap) }
    const to = { text: "", parts: textParts(came.snap) }
    const length = from.parts.reduce((sum, [, , size]) => sum + size, 0)
    for (const { old, fresh, length: size } of segments({ from, fromAt: 0, to, toAt: 0, length })) {
      this.link(old, fresh, size, undefined, undefined)
    }
  }

  private replace(gone: Removed, came: Added): void {
    this.replaced.push([gone.id, came.id])
    this.paired.add(gone.id).add(came.id)
    // The new block is where the old one was listed, so that a move made of it can still be told and undone.
    if (gone.place && came.place) addCopy(this.copies, gone.place.ref, came.place.ref)
    const fresh = new Map(childrenIn(came.snap).map((entry) => [entry.child, entry.ref]))
    for (const { child, ref } of childrenIn(gone.snap)) {
      const to = fresh.get(child)
      if (to) addCopy(this.copies, ref, to)
    }
  }
}
