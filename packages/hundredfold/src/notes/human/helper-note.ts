/**
 * One note's document, which is open here, in the notes helper, and nowhere else. It is what `admit` lets in and
 * nothing more, and what it refuses (`live-check.ts`) cannot be gone round: every write, a page's, code's, a repair's or
 * forwarded words, goes through it. It keeps no deleted text, and it never holds an update Yjs could not integrate,
 * which it would keep uncollected. What is stored and told is what the document made of an update, never the bytes that
 * came in: an update sent again can hold words removed since.
 */
import * as Y from "yjs"
import { blocksOf, type Blocks } from "./change-tree.js"
import type { AppliedUpdate, Kept, Part, Seen } from "./helper-protocol.js"
import { ChangeRecorder, NotRecorded, type Stated } from "./change-record.js"
import type { ChangeRecord, Copy, Span } from "./change-types.js"
import { inTheNote } from "./forward.js"
import { append } from "./change-values.js"
import { applyUpdate } from "./live-apply.js"
import {
  decodeBounded, isPiecemeal, MAX_STORED_BYTES, MAX_UPDATE_BYTES, MAX_WRITERS, NEARLY_WORN, newWriters, type Decoded,
} from "./live-bounds.js"
import { addedIsSound, appsAreSound, documentIsSound, fitOf, itemsBetween, needsOf, unmet } from "./live-check.js"
import type { AfterUpdate, Aftermath, Author, Recorded, Refusal, Unplaced, Watched, Written } from "./live-types.js"
import { searchText, type SearchText } from "./live-words.js"
import { findBreaks, repairTree, stillBroken, tooDeep, type Break } from "./repair.js"
import { decodedOnce, takenOut, type Taken, namedAmong } from "./taken-out.js"

/** What a note's words may grow to. The whole document as it is stored, settings and all, has its own bound. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024
/**
 * What an item can add to the stored document beside the bytes it came in: its place in the list of deletions, or what
 * says where it stands once it is split off another.
 */
const BYTES_BESIDE_EACH = 20

export type Log = (message: string) => void

/** Why something is being written. */
interface Source {
  /** Written by code. */
  code?: boolean
  /** Not held to what a note may grow to: it mends, takes back or moves what is there already. */
  unbounded?: boolean
  /** How many writers a page's update may add. */
  room?: number
  /** Nothing that adds to the note is taken. */
  heavy?: boolean
  /** A write that is recorded: by what, as part of a change or by itself, and what it says it copied. */
  partOf?: { late: Pick<Late, "recorder" | "failed">; copied: Copy[] }
}

/** What records one change, or one update of one. */
export interface Recorder {
  add(...args: Parameters<ChangeRecorder["add"]>): void
  complete(completion: Parameters<ChangeRecorder["complete"]>[0]): void
  record(): ChangeRecord
  /** The same, not copied: to be read at once and not altered (`ChangeRecorder.standing`). */
  standing(): ChangeRecord
  close(): ChangeRecord
  /** Told that part of what it was to record never reached it: what it has is not the whole of it. */
  lose?(): void
  /** Told before words that arrived late are written: what it has so far is kept, for where those cannot be committed. */
  beforeLate?(): void
}

/** What the history gives a page's update to be recorded by. */
export interface Recording {
  recorder: Recorder
  /** For a write of late words that is kept out of the history: what records it, and what is kept of it. */
  aside(by: Author, stated: Stated): { recorder: Recorder; kept(): Kept | undefined }
  /** Every record before the change this update is part of, oldest first. */
  earlier(): readonly Recorded[]
}

/**
 * What the step for late words will be given: the part of the update that was new, what it took out unseen, and its
 * record, still open. `failed` once any of that could not be had.
 */
interface Late {
  update: Uint8Array
  taken: Taken
  recorder: Recorder
  failed?: boolean
  recording?: Recording
}

/** The recorder takes `unseen` once the module for late words is here. */
type RecordOptions = NonNullable<Parameters<ChangeRecorder["add"]>[1]> & { unseen?: ReadonlySet<string> }

/**
 * A copy of the document to write on, and the parts that make the document as the copy has it. Writes one after another
 * keep one between them, in step with the document, so that all of the note is not copied again for each.
 */
interface Draft {
  copy: Y.Doc
  parts: Uint8Array[]
}

interface Drafts {
  kept?: Draft
}

interface Done {
  made: Uint8Array[]
  added: Span[]
  /** How many writers it added. */
  writers: number
  late?: Late
}

/** `dropped`: the update had been applied before it was refused, so the document holds what it may not. */
type Admitted = Done | { waiting: true } | { refused: Refusal; dropped?: boolean }

/** Bytes of one item's words, if it is a piece of a text. */
const textBytes = (item: Y.Item | Y.GC): number =>
  item instanceof Y.Item && item.content instanceof Y.ContentString && item.parent instanceof Y.Text
    ? Buffer.byteLength(item.content.str)
    : 0

function textSize(doc: Y.Doc): number {
  let size = 0
  for (const structs of doc.store.clients.values()) {
    for (const item of structs) if (!item.deleted) size += textBytes(item)
  }
  return size
}

/** Each thing deleted can split an item twice. */
const sizeOf = ({ structs, ds }: Decoded): number =>
  structs.length + 2 * [...ds.clients.values()].reduce((sum, ranges) => sum + ranges.length, 0)

const itemsIn = (doc: Y.Doc): number => [...doc.store.clients.values()].reduce((sum, items) => sum + items.length, 0)

const lengthOf = (parts: readonly Uint8Array[]): number => parts.reduce((sum, part) => sum + part.length, 0)

/** What a transaction added, and by how many bytes of text the note grew. */
function measure(tr: Y.Transaction): { added: Span[]; grown: number } {
  const added: Span[] = []
  let grown = 0
  for (const [client, end] of tr.afterState) {
    const start = tr.beforeState.get(client) ?? 0
    if (end > start) added.push([client, start, end - start])
  }
  for (const item of itemsBetween(tr.doc, tr.beforeState, tr.afterState)) if (!item.deleted) grown += textBytes(item)
  Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
    if (item.id.clock < (tr.beforeState.get(item.id.client) ?? 0)) grown -= textBytes(item)
  })
  return { added, grown }
}

/** Brings a draft up to what the document took of its last write, with what Yjs did after it. */
function follow(draft: Draft, made: Uint8Array[]): Draft {
  for (const part of made) applyUpdate(draft.copy, part)
  append(draft.parts, made)
  return draft
}

/** Whether a transaction could have changed which block is listed where. */
function touchesTree(tr: Y.Transaction): boolean {
  const blocks = tr.doc.getMap("blocks") as unknown
  return [...tr.changed].some(([type, keys]) =>
    type === blocks || type._item?.parentSub === "sys:children" || keys.has("sys:children") || keys.has("sys:flavour"))
}

function docOf(parts: readonly Uint8Array[]): Y.Doc {
  const doc = new Y.Doc()
  for (const part of parts) applyUpdate(doc, part)
  doc.getMap("blocks")
  return doc
}

interface Integrated {
  /** The document's own account of what changed, which is what is stored and told. */
  made: Uint8Array[]
  added: Span[]
  grown: number
  /** How many items the update can have added to the document. */
  items: number
  /** Whether it could have changed which block is listed where. */
  tree: boolean
  problem?: Refusal
}

/**
 * Applies an update that needs nothing more, and says what became of it. `page`: a page sent it, which is asked about
 * custom apps as well. `seen` is given each transaction whose additions are sound, before Yjs drops what it deleted.
 */
function integrate(
  doc: Y.Doc,
  update: Uint8Array,
  decoded: Decoded,
  page: boolean,
  seen?: (tr: Y.Transaction) => void,
): Integrated {
  const items = sizeOf(decoded)
  const applied: Integrated = { made: [], added: [], grown: 0, items, tree: false }
  // Yjs may follow an update with a transaction of its own, to tidy formatting: all of them count as this one.
  const check = (tr: Y.Transaction): void => {
    if (applied.problem) return
    const { doc: to, beforeState, afterState } = tr
    if (!addedIsSound(to, beforeState, afterState) || (page && !appsAreSound(to, beforeState, afterState))) {
      applied.problem = "id"
      return
    }
    seen?.(tr)
    const measured = measure(tr)
    append(applied.added, measured.added)
    applied.grown += measured.grown
    applied.tree ||= touchesTree(tr)
  }
  const keep = (part: Uint8Array): void => void applied.made.push(part)
  doc.on("afterTransaction", check)
  doc.on("update", keep)
  try {
    applyUpdate(doc, update, decoded)
  } catch {
    applied.problem ??= "unreadable"
  }
  doc.off("afterTransaction", check)
  doc.off("update", keep)
  applied.problem ??= leftOver(doc)
  return applied
}

/** What no transaction tells of: an update Yjs has kept for later, and a root that is not the note's. */
function leftOver(doc: Y.Doc): Refusal | undefined {
  // A dependency `fitOf` cannot see, as two items that each need the other.
  if (doc.store.pendingStructs || doc.store.pendingDs) return "unreadable"
  return [...doc.share.keys()].some((name) => name !== "blocks") ? "id" : undefined
}

const namesDeletions = (update: Uint8Array): boolean => decodedOnce(update).ds.clients.size > 0

/** Nothing for what is not an update, or is past the bounds. */
function decode(update: Uint8Array): Decoded | undefined {
  try {
    return decodeBounded(update)
  } catch {
    return undefined
  }
}

/** What the step for late words came to. */
type Moved = Pick<AppliedUpdate, "late" | "unplaced" | "found">

export interface PageUpdate {
  update: Uint8Array
  by: Author
  oneAction: boolean
  returning?: boolean
  watch?: Watched[]
  room: number
  heavy: boolean
  recording?: Recording
}

/** What the sender removed of the words reported to them, by the one thing they did. */
const removedBy = ({ update, oneAction, watch }: PageUpdate): { removed?: Span[] } =>
  oneAction && watch ? { removed: namedAmong(update, watch.flatMap(({ units }) => units)) } : {}

export class NoteDoc {
  private doc: Y.Doc
  private textSize = 0
  /** Of the document as it would be stored: no less than the truth, and exact where it would be past the limit. */
  private storedSize = 0
  /**
   * The client id of what code writes. One for as long as the note is loaded, so that each write does not add one more to
   * the state vector, and a new one at each load, so that no number is used twice.
   */
  private writer: number
  /** It has been said in the log that the note is nearly out of writers. */
  private warned = false
  private breaks: Break[] = []
  /** The tree may have changed since `breaks` was found. */
  private stale = true
  /** How many blocks stand deeper than a note goes: none, but for a note stored before there was a bound. */
  private deep = 0

  /** Throws for stored parts that hold something a note may not. */
  constructor(
    private readonly id: string, parts: readonly Uint8Array[], private readonly log: Log,
    private readonly newWriter = (): number => new Y.Doc().clientID,
  ) {
    this.writer = this.newWriter()
    this.doc = docOf(parts)
    if (!documentIsSound(this.doc)) throw new Error(`Note ${id} holds something a note may not`)
    this.deep = tooDeep(this.doc)
    this.measureDoc(lengthOf(parts))
  }

  /** Its blocks as they stand. */
  blocks(): Blocks {
    return blocksOf(this.doc)
  }

  private measureDoc(bytes: number): void {
    this.textSize = textSize(this.doc)
    this.storedSize = bytes
    this.sizeUp(BYTES_BESIDE_EACH * itemsIn(this.doc))
  }

  /** How the document stands. The words are read only if asked for: they cost the most. */
  seen(words = false): Seen {
    if (this.stale) this.look()
    return {
      stateVector: Y.encodeStateVector(this.doc),
      breaks: this.breaks,
      size: this.storedSize,
      words: words ? this.words() : undefined,
    }
  }

  private look(): void {
    this.guard("Looking at the tree", () => {
      this.breaks = findBreaks(this.doc)
      this.stale = false
    })
  }

  /** Nothing if they cannot be read. That never stops the note being written or opened. */
  private words(): SearchText | undefined {
    try {
      return searchText(this.doc)
    } catch (error) {
      this.log(`The words of note ${this.id} could not be read for search: ${String(error)}`)
      return undefined
    }
  }

  diff(stateVector?: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc, stateVector)
  }

  /** The whole document for folding, if its tree is sound. */
  version(): Uint8Array | undefined {
    if (this.stale) this.look()
    return this.stale || this.breaks.length ? undefined : Y.encodeStateAsUpdate(this.doc)
  }

  /** The whole document with its tree mended, for a version of one that is broken. */
  mended(): Uint8Array {
    return Y.encodeStateAsUpdate(this.copy())
  }

  /** A copy that shares nothing with the document, mended if the tree is broken. */
  copy(): Y.Doc {
    const copy = docOf([Y.encodeStateAsUpdate(this.doc)])
    if (findBreaks(copy).length) repairTree(copy)
    return copy
  }

  broken(): boolean {
    return findBreaks(this.doc).length > 0
  }

  /* ── The one way in ─────────────────────────────────────────────────────── */

  /**
   * Applies an update and looks at what it added. A refused update may have been applied in part or whole: the caller
   * puts the document back. `watch` makes what the step for late words will be given, asked right before applying.
   */
  private admit(update: Uint8Array, source: Source, watch?: () => Late, marked = false): Admitted {
    if (!source.code && update.length > MAX_UPDATE_BYTES) return { refused: "large" }
    const decoded = decode(update)
    if (!decoded) return { refused: "unreadable" }
    const fit = fitOf(this.doc, decoded)
    if (fit === "waits") return { waiting: true }
    const writers = newWriters(this.doc, decoded)
    const over = this.overBounds(decoded, source, writers)
    if (over) return { refused: over }
    const late = watch?.()
    // The mark is for the update as the page made it: not for part of it, nor for what Yjs does after it.
    const applied = source.partOf
      ? this.integratePart(update, decoded, source.partOf)
      : this.integrateRecorded(update, decoded, { late, marked: fit === "new" && marked, page: !source.code })
    return this.settle(applied, source, writers, late)
  }

  private settle(applied: Integrated, source: Source, writers: number, late: Late | undefined): Admitted {
    const problem = this.problemWith(applied, source)
    if (problem) {
      if (late) this.closeRecord(late)
      return { refused: problem, dropped: true }
    }
    this.stale ||= applied.tree
    if (applied.made.length) this.warnIfWorn()
    return { made: applied.made, added: applied.added, writers, late }
  }

  private problemWith(applied: Integrated, source: Source): Refusal | undefined {
    const tooLarge = this.grow(applied) && !source.unbounded
    const adds = source.heavy && applied.added.length > 0
    return applied.problem ?? (tooLarge || adds || this.deepens(applied, source) ? "large" : undefined)
  }

  /**
   * Whether a page's update takes blocks further down than a note goes. What code writes puts back what a note held, or
   * was asked about before it was written (helper-works.ts).
   */
  private deepens({ tree }: Integrated, { code }: Source): boolean {
    if (!tree) return false
    const deep = tooDeep(this.doc)
    if (!code && deep > this.deep) return true
    this.deep = deep
    return false
  }

  /** Why an update that fits is not to be applied at all, if it is not. */
  private overBounds(decoded: Decoded, { code, room = 0 }: Source, writers: number): Refusal | undefined {
    if (isPiecemeal(decoded)) return "unreadable"
    // A page brings a writer of its own. Code has one for each load, and is not refused for what others have done.
    if (code || !writers) return undefined
    if (this.doc.store.clients.size + writers > MAX_WRITERS) return "worn"
    return writers > room ? "unreadable" : undefined
  }

  /**
   * `integrate`, with each of its transactions given to the recorder. The first is the update itself: only it carries
   * the page's mark, and what it took out unseen is asked before the recorder has it. A fault in either gives up the
   * step for late words, never the update.
   */
  private integrateRecorded(
    update: Uint8Array,
    decoded: Decoded,
    { late, marked, page }: { late: Late | undefined; marked: boolean; page: boolean },
  ): Integrated {
    if (!late) return integrate(this.doc, update, decoded, page)
    let first = true
    return integrate(this.doc, update, decoded, page, (tr) => {
      const own = first
      first = false
      if (late.failed) return
      this.record(late, "Recording an update for words that arrive late", () => {
        // The list of deletions is the same in what `late` holds, which is decoded once for the whole step.
        if (own) late.taken = takenOut(tr, late.update)
        const options: RecordOptions = { oneAction: own && marked, unseen: own ? late.taken.unseen : undefined }
        late.recorder.add(tr, options)
      })
      if (late.failed) late.recorder.lose?.()
    })
  }

  /**
   * `integrate`, for a write that is part of a page's change, which its recorder has the start of. One that is refused
   * leaves that record naming what the note never got, which an undo does not find and passes over.
   */
  private integratePart(update: Uint8Array, decoded: Decoded, { late, copied }: NonNullable<Source["partOf"]>): Integrated {
    let first = true
    return integrate(this.doc, update, decoded, false, (tr) => {
      const options: RecordOptions = { copied: first ? copied : [] }
      first = false
      if (late.failed) return
      this.record(late, "Recording words that arrived late", () => late.recorder.add(tr, options))
      if (late.failed) late.recorder.lose?.()
    })
  }

  /**
   * Gives the recorder one transaction. A fault gives up the step for late words. A change that is not recorded keeps
   * that step, which then reads an empty record of it: what arrives for what it moved is reported, and is still its
   * typist's.
   */
  private record(late: Pick<Late, "failed">, what: string, work: () => void): void {
    late.failed = true
    this.guard(what, () => {
      try {
        work()
      } catch (error) {
        if (!(error instanceof NotRecorded)) throw error
        this.log(`A change to note ${this.id} was not recorded: ${error.message}`)
      }
      late.failed = false
    })
  }

  /**
   * The sum is never under the truth, so only one that is past the limit needs the document measured. Deleting is never
   * refused, though it splits items: a note can be taken past the limit that way, by about an item for each thing in it.
   */
  private sizeUp(bytes: number): void {
    this.storedSize += bytes
    if (this.storedSize > MAX_STORED_BYTES) this.storedSize = Y.encodeStateAsUpdate(this.doc).length
  }

  /**
   * Counts what an update added, and says whether it takes a note past what it may grow to. Only what makes it bigger
   * does, so that a note that is past it can be made smaller.
   */
  private grow({ grown, added, made, items }: Integrated): boolean {
    const words = grown > 0 && this.textSize + grown > MAX_TEXT_BYTES
    this.textSize += grown
    const before = this.storedSize
    this.sizeUp(made.reduce((sum, part) => sum + part.length, BYTES_BESIDE_EACH * items))
    // Past the limit, both are measured: `before` below it was no less than the truth, and above it was exact.
    const stored = added.length > 0 && this.storedSize > MAX_STORED_BYTES && this.storedSize > before
    return words || stored
  }

  private warnIfWorn(): void {
    const writers = this.doc.store.clients.size
    if (this.warned || writers < NEARLY_WORN) return
    this.warned = true
    this.log(`Note ${this.id} has had ${writers} of the ${MAX_WRITERS} writers it may have; a copy of it starts afresh`)
  }

  /* ── Code ───────────────────────────────────────────────────────────────── */

  /**
   * Runs `work` on a copy and lets what it wrote in through `admit`. A refused write leaves the document as it was. If
   * `work` throws, nothing has changed. `apart`: work that needs transactions of its own. With `drafts`, the copy is
   * kept for the next write that is given it.
   */
  commit<T>(
    source: Source, work: (copy: Y.Doc) => T, { apart = false, drafts = {} as Drafts } = {},
  ): { admitted: Admitted; result: T } {
    const draft = drafts.kept ?? this.draft()
    // Not to be written on again if anything goes wrong.
    drafts.kept = undefined
    const { copy, parts } = draft
    const made: Uint8Array[] = []
    const keep = (part: Uint8Array): void => void made.push(part)
    copy.on("update", keep)
    // In one transaction, so that what it wrote comes as one compact update.
    const result = apart ? work(copy) : copy.transact(() => work(copy))
    copy.off("update", keep)
    const admitted: Admitted = made.length
      ? this.admit(Y.mergeUpdates(made), { ...source, code: true })
      : { made: [], added: [], writers: 0 }
    if ("refused" in admitted) this.restore(parts)
    else if ("made" in admitted) drafts.kept = follow(draft, admitted.made)
    return { admitted, result }
  }

  private draft(): Draft {
    const before = Y.encodeStateAsUpdate(this.doc)
    const copy = docOf([before])
    copy.clientID = this.writer
    return { copy, parts: [before] }
  }

  private restore(parts: readonly Uint8Array[]): void {
    this.doc = docOf(parts)
    this.writer = this.newWriter()
    this.measureDoc(lengthOf(parts))
    this.stale = true
  }

  /** What is still broken as it was, mended. `recorder` records it, told of the copies in `stated`. */
  mend(earlier: Break[], recorder?: Recorder, stated?: Stated): Uint8Array[] {
    const still = stillBroken(earlier, findBreaks(this.doc))
    if (!still.length) return []
    const partOf = recorder && { late: { recorder }, copied: [] }
    const { admitted } = this.commit({ unbounded: true, partOf }, (copy) => {
      const { copies } = repairTree(copy, still)
      stated?.copies.push(...copies)
    })
    this.stale = true
    return "made" in admitted ? admitted.made : []
  }

  /** Which of these characters, reported as put nowhere, an undo or a restore has brought back. */
  found(records: () => readonly Recorded[], watch?: readonly Watched[]): { found?: Span[] } {
    let found: Span[] | undefined
    if (watch) this.guard("Looking for reported words", () => void (found = inTheNote(this.doc, records, watch)))
    return { found }
  }

  /* ── Pages ──────────────────────────────────────────────────────────────── */

  /** A page's update, and the words that arrived late moved to where they belong. */
  apply(page: PageUpdate, afterUpdate: AfterUpdate | undefined):
    Omit<AppliedUpdate, keyof Seen> | { waits: true; lacks: [number, number][] } | { refused: Refusal; dropped?: boolean } {
    const watch = (afterUpdate || page.recording) && (() => this.watchFor(page.update, page.recording))
    const admitted = this.admit(page.update, { room: page.room, heavy: page.heavy }, watch, page.oneAction)
    if ("waiting" in admitted) return { waits: true, lacks: unmet(this.doc, needsOf(decodeBounded(page.update))) }
    if ("refused" in admitted) return admitted
    const moved: Moved = { late: [], unplaced: [] }
    if (afterUpdate && admitted.late) this.arrived(page, admitted, admitted.late, afterUpdate, moved)
    return { made: admitted.made, writers: admitted.writers, ...moved, ...removedBy(page) }
  }

  private watchFor(update: Uint8Array, recording?: Recording): Late {
    const taken: Taken = { late: [], unseen: new Set() }
    // Trimmed to what is new with its list of deletions left whole: that list is what the sender removed, and what tells
    // apart what it took out unseen. Never the document's own emitted update, which lists all that was deleted.
    return {
      update: Y.diffUpdate(update, Y.encodeStateVector(this.doc)), taken, recording,
      recorder: recording?.recorder ?? new ChangeRecorder(),
    }
  }

  private closeRecord({ recorder }: Late): void {
    this.guard("Closing the record of an update", () => void recorder.close())
  }

  /**
   * The step for words that arrive late. Run too for an update that changed nothing but names something deleted: the note
   * may have dropped that already, and hold a copy of it. Its failure never costs the update, which is in already.
   */
  private arrived(
    page: PageUpdate, { added, made }: Done, late: Late, afterUpdate: AfterUpdate,
    into: Moved,
  ): void {
    if (!late.failed && (made.length || namesDeletions(late.update))) {
      const moved = this.guard("Moving words that arrived late", () => this.moveLate(page, added, late, afterUpdate, into))
      // Stopped part way, the record does not say what became of all it wrote.
      if (!moved) late.recorder.lose?.()
    }
    this.closeRecord(late)
  }

  private moveLate(
    { update: sent, by, oneAction, returning, watch }: PageUpdate, added: Span[], late: Late, afterUpdate: AfterUpdate,
    into: Moved,
  ): void {
    const { update, taken, recorder, recording } = late
    const records = (): Recorded[] => [...(recording?.earlier() ?? []), { by, record: recorder.standing() }]
    const aftermath: Aftermath | undefined = afterUpdate(
      { noteId: this.id, doc: this.doc, update, sent, added, taken, by, watch, oneAction, returning, records })
    if (!aftermath) return
    const { writes, complete, found } = aftermath
    const failed: Unplaced[] = []
    if (writes.length) recorder.beforeLate?.()
    const drafts: Drafts = {}
    for (const one of writes) {
      const written = this.writeLate(one, late, drafts)
      if (written) into.late.push({ by: one.by, otherwise: one.otherwise, then: one.then, ...written })
      else append(failed, one.otherwise ?? [])
    }
    if (complete) recorder.complete(complete(this.doc))
    if (watch && found) into.found = found(watch)
    append(into.unplaced, aftermath.unplaced)
    append(into.unplaced, failed)
  }

  /** Nothing if the write is not in the note. One that fails does not cost those after it, or what is said of them. */
  private writeLate(
    { by, write, own }: Aftermath["writes"][number], late: Late, drafts: Drafts,
  ): Pick<Part, "made" | "history"> | undefined {
    let written: Pick<Part, "made" | "history"> | undefined
    this.guard("Writing words that arrived late", () => {
      const stated: Stated = { copies: [], replaced: [] }
      const aside = own ? undefined : late.recording?.aside(by, stated)
      const recorder = own ? late : aside
      const partOf = recorder && { late: recorder, copied: [] as Copy[] }
      const { admitted } = this.commit({ unbounded: true, partOf }, (copy) => {
        const { copies } = write(copy)
        // A change's own write says what it copied there; a record of its own is told at its making.
        if (own && partOf) partOf.copied = copies
        else stated.copies.push(...copies)
      }, { drafts })
      if ("made" in admitted) written = { made: admitted.made, history: aside?.kept() }
      if ("refused" in admitted) this.log(`Words that arrived late in note ${this.id} were not moved: ${admitted.refused}`)
    })
    return written
  }

  /** Runs what is not the document's own, whose failure is not the note's. */
  private guard(what: string, work: () => void): boolean {
    try {
      work()
      return true
    } catch (error) {
      this.log(`${what} of note ${this.id} failed: ${String(error)}`)
      return false
    }
  }
}

export type CodeWrite = (copy: Y.Doc) => Written<unknown>
