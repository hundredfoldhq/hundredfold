/**
 * The gateway's one live copy of each open note (specs/025-notes-canvas: plan.md P4). Every write to a note goes through
 * here: it is checked, held in memory, written to the database within a quarter of a second and told to whoever listens.
 *
 * THIS MODULE DOES NOT DECIDE WHO MAY REACH A NOTE. A caller asks `access.ts` before it opens one, and again before
 * each thing it does with it. Whatever waits here (`read`, `write`, an update held back) may be applied after access has
 * gone, so the caller asks again inside `work`, or in `may`.
 *
 * The document never leaves this module: a caller is given its bytes, or a copy. That is what makes `admit` the one way
 * in, and what it refuses (`live-check.ts`) cannot be gone round. It keeps no deleted text, and it never holds an update
 * Yjs could not integrate, which it would keep uncollected. What is stored and what listeners are told is what the
 * document made of an update, never the bytes that came in: an update sent again can hold words removed since. So what a
 * page is sent never contains removed words.
 *
 * What code writes is committed before anybody hears of it, so that no page can send it back in as its own. What a person
 * types is told at once: a gateway that stops within the quarter second can get it back from another page, under that
 * page's name.
 */
import type { Database } from "better-sqlite3"
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import { logger } from "../../shared/logger.js"
import { ChangeRecorder } from "./change-record.js"
import type { Copy, Span } from "./change-types.js"
import { forwardLate } from "./forward.js"
import {
  decodeBounded, isPiecemeal, MAX_NEW_WRITERS, MAX_STORED_BYTES, MAX_UPDATE_BYTES, MAX_WRITERS, NEARLY_WORN, newWriters,
  type Decoded,
} from "./live-bounds.js"
import { applyUpdate } from "./live-apply.js"
import { addedIsSound, documentIsSound, fitOf, itemsBetween, needsOf, unmet } from "./live-check.js"
import { foldParts, searchText, storedParts, writeParts, type SearchText } from "./live-store.js"
import type {
  Aftermath, AfterUpdate, Applied, Arrival, Author, Listener, LiveNote, LiveNotes, Recorded, Refusal, Unplaced, Written,
} from "./live-types.js"
import { findBreaks, repairTree, stillBroken, type Break } from "./repair.js"
import { takenOut, type Taken } from "./taken-out.js"

export { copyContent } from "./live-copy.js"
export type * from "./live-types.js"

/** After the first change that is not on the disk. The write itself has the rest of the quarter second. */
const WRITE_AFTER_MS = 200
const WRITE_AGAIN_MS = 1_000
/** How long a broken tree has to mend itself, and how long anything waits for that. */
const SOUND_WITHIN_MS = 2_000
/** How long a note stays loaded with nobody holding it. */
const KEEP_MS = 60_000
/** A log this long is folded into the state while the note is still open. */
const FOLD_AT_ROWS = 500
/** What a note's words may grow to. The whole document as it is stored, settings and all, has its own bound. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024
/**
 * What an item can add to the stored document beside the bytes it came in: its place in the list of deletions, or what
 * says where it stands once it is split off another.
 */
const BYTES_BESIDE_EACH = 20
/** Updates that wait for something are kept in memory alone, and only so many of one connection's. */
const MAX_WAITING = 256
const MAX_WAITING_BYTES = 4 * 1024 * 1024
/** One that lacks what more writers than this wrote is not held. */
const MAX_WAITED_FOR = 256

export interface LiveOptions {
  afterUpdate?: AfterUpdate
}

/** Why something is being written. A repair is the gateway's own and nobody's. */
interface Source {
  by?: Author
  from?: Listener
  /** Written by code: committed before anybody hears of it. */
  code?: boolean
  /** Not held to what a note may grow to: it mends, takes back or moves what is there already. */
  unbounded?: boolean
  /** A page's update, for the step for late words: the mark it came with. */
  page?: { oneAction: boolean }
  /** A write that is part of a page's change: the record of that change, and what the write copied. */
  partOf?: { late: Late; copied: Copy[] }
}

/** No row, or a purged one. Every other failure to load can pass, and costs the note nothing. */
class NoSuchNote extends Error {}

interface Held {
  update: Uint8Array
  by: Author
  how: Arrival
  /** What it still lacks, as `[writer, how much of theirs]`. It is not read again until none is left. */
  lacks: [number, number][]
}

interface Done {
  seq: number
  added: Span[]
  /** The note is not as it was: an update sent again changes nothing. */
  changed: boolean
  late?: Late
}

/**
 * What the step for late words will be given: the part of the update that was new, what it took out unseen, and its
 * record, still open. `failed` once any of that could not be had.
 */
interface Late {
  update: Uint8Array
  taken: Taken
  recorder: ChangeRecorder
  failed?: boolean
}

/** Code's writes that are to be committed together: what listeners are to hear of them after that. */
interface Batch {
  told: { part: Uint8Array; from: Listener | undefined; seq: number }[]
  /** Whether any could have changed which block is listed where. */
  tree: boolean
}

/** The recorder takes `unseen` once the module for late words is here. */
type RecordOptions = NonNullable<Parameters<ChangeRecorder["add"]>[1]> & { unseen?: ReadonlySet<string> }

type Admitted = Done | { waiting: true } | { refused: Refusal }

const nameOf = (by: Author): string => ("person" in by ? by.person : (by.agent ?? "unrecorded"))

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

/** Whether a transaction could have changed which block is listed where. */
function touchesTree(tr: Y.Transaction): boolean {
  const blocks = tr.doc.getMap("blocks") as unknown
  return [...tr.changed].some(([type, keys]) =>
    type === blocks || type._item?.parentSub === "sys:children" || keys.has("sys:children") || keys.has("sys:flavour"))
}

/** A copy that shares nothing with the document. */
function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  copy.getMap("blocks")
  return copy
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
 * Applies an update that needs nothing more, and says what became of it. `seen` is given each transaction whose
 * additions are sound, before Yjs drops what it deleted.
 */
function integrate(doc: Y.Doc, update: Uint8Array, decoded: Decoded, seen?: (tr: Y.Transaction) => void): Integrated {
  const items = sizeOf(decoded)
  const applied: Integrated = { made: [], added: [], grown: 0, items, tree: false }
  // Yjs may follow an update with a transaction of its own, to tidy formatting: all of them count as this one.
  const check = (tr: Y.Transaction): void => {
    if (applied.problem) return
    if (!addedIsSound(tr.doc, tr.beforeState, tr.afterState)) {
      applied.problem = "id"
      return
    }
    seen?.(tr)
    const measured = measure(tr)
    applied.added.push(...measured.added)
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

const namesDeletions = (update: Uint8Array): boolean => Y.decodeUpdate(update).ds.clients.size > 0

class Note {
  /** Nothing while the note has to be loaded again and cannot be: then none is served, changed or folded. */
  private loaded?: Y.Doc
  private loadTimer?: NodeJS.Timeout
  /** How long until a load that failed is tried again, twice as long each time. */
  private loadAfter = WRITE_AGAIN_MS
  private textSize = 0
  /** Of the document as it would be stored: no less than the truth, and exact where it would be past the limit. */
  private storedSize = 0
  /**
   * The client id of what code writes. One for as long as the note is loaded, so that each write does not add one more to
   * the state vector, and a new one at each load, so that no number is used twice.
   */
  private writer = 0
  /** It has been said in the log that the note is nearly out of writers. */
  private warned = false
  private readonly listeners = new Map<Listener, Author | undefined>()
  /** Changes applied since the last write to the database. */
  private unwritten: Uint8Array[] = []
  private writtenBy?: string
  /** A page was answered with a number for what is written already, and waits to hear that it is saved. */
  private owed = false
  private seq = 0
  private rows = 0
  /** What search has of the note. Nothing if it may be behind what is written. */
  private indexed?: SearchText
  private waiting: Held[] = []
  /** How many writers each connection has added to the note. */
  private readonly brought = new WeakMap<Listener, number>()
  /** Set while updates that waited are applied, so that the tree is looked at once, after the last. */
  private lookLater?: { tree: boolean }
  /** Set while code's writes are gathered to be committed together. */
  private batch?: Batch
  /** Connections that have had an update refused, and why. */
  private readonly turnedAway = new WeakMap<Listener, Refusal>()
  private readonly whenSound = new Set<() => void>()
  private writeTimer?: NodeJS.Timeout
  private repairTimer?: NodeJS.Timeout
  private letGoTimer?: NodeJS.Timeout
  private holds = 0
  gone = false

  constructor(
    private readonly db: Database,
    readonly id: string,
    private readonly options: LiveOptions,
    private readonly forget: () => void,
  ) {
    this.load()
    this.indexed = this.words()
  }

  /* ── Loading and letting go ─────────────────────────────────────────────── */

  private get doc(): Y.Doc {
    if (!this.loaded) throw new Error(`Note ${this.id} cannot be read just now`)
    return this.loaded
  }

  private load(): void {
    const stored = storedParts(this.db, this.id)
    if (!stored) throw new NoSuchNote(`There is no note ${this.id}`)
    const doc = new Y.Doc()
    for (const part of [...stored.state, ...stored.log, ...this.unwritten]) applyUpdate(doc, part)
    doc.getMap("blocks")
    if (!documentIsSound(doc)) {
      doc.destroy()
      throw new Error(`Note ${this.id} holds something a note may not`)
    }
    this.loaded = doc
    this.writer = new Y.Doc().clientID
    this.rows = stored.log.length
    this.textSize = textSize(doc)
    this.storedSize = [...stored.state, ...stored.log, ...this.unwritten].reduce((sum, part) => sum + part.length, 0)
    this.sizeUp(BYTES_BESIDE_EACH * itemsIn(doc))
    this.lookAtTree()
  }

  hold(): void {
    clearTimeout(this.letGoTimer)
    this.holds++
  }

  unhold(): void {
    if (--this.holds > 0 || this.gone) return
    this.letGoTimer = setTimeout(() => this.letGo(), KEEP_MS)
    this.letGoTimer.unref()
  }

  private letGo(): void {
    if (this.write()) return this.end()
    // Not on the disk: it is kept until it is.
    this.letGoTimer = setTimeout(() => this.letGo(), KEEP_MS)
  }

  /** Writes what is waiting, folds a sound note, and lets go. */
  end(): void {
    if (this.gone) return
    // Nothing thrown for one note may leave the next one unwritten.
    this.guard("Letting go", () => {
      this.ready()
      if (this.write()) this.foldIfSound()
    })
    this.drop()
  }

  /** The note is no longer to be served: its listeners are told, and nothing of it is written again. */
  discard(): void {
    if (this.gone) return
    this.tell((listener) => listener.gone?.())
    this.drop()
  }

  /** Lets go without writing anything. */
  private drop(): void {
    this.gone = true
    clearTimeout(this.writeTimer)
    clearTimeout(this.repairTimer)
    clearTimeout(this.letGoTimer)
    clearTimeout(this.loadTimer)
    this.unwritten = []
    this.waiting = []
    this.listeners.clear()
    this.releaseWaiters()
    this.loaded?.destroy()
    this.loaded = undefined
    this.forget()
  }

  /* ── The disk ───────────────────────────────────────────────────────────── */

  private scheduleWrite(after = WRITE_AFTER_MS): void {
    this.writeTimer ??= setTimeout(() => this.write(), after)
  }

  /** Whether there are changes to write, or words for search to catch up with. */
  private isDirty(): boolean {
    return this.unwritten.length > 0 || (!!this.loaded && !this.indexed)
  }

  /** False if it could not be written, in which case it is tried again. `tell` is false where the caller tells. */
  private write(tell = true): boolean {
    clearTimeout(this.writeTimer)
    this.writeTimer = undefined
    if (!this.isDirty()) {
      if (this.owed && tell) this.tellSaved()
      return true
    }
    try {
      const rows = this.commitToDisk()
      if (rows === undefined) {
        this.discard()
        return true
      }
      this.rows += rows
    } catch (error) {
      logger.warn(`Note ${this.id} could not be written: ${String(error)}`)
      this.scheduleWrite(WRITE_AGAIN_MS)
      return false
    }
    this.unwritten = []
    this.writtenBy = undefined
    if (tell) this.tellSaved()
    if (this.rows >= FOLD_AT_ROWS) this.foldIfSound()
    return true
  }

  /**
   * The words for search, or nothing if they cannot be read. That never stops the note being written or opened: search
   * keeps what it last had.
   */
  private words(): SearchText | undefined {
    try {
      return searchText(this.doc)
    } catch (error) {
      logger.warn(`The words of note ${this.id} could not be read for search: ${String(error)}`)
      return undefined
    }
  }

  /**
   * What is waiting, in one transaction: how many rows it took. Nothing for a note purged meanwhile. A note with no
   * document is written all the same, and its words for search once it has one again.
   */
  private commitToDisk(): number | undefined {
    const text = this.loaded && this.words()
    const rows = writeParts(this.db, this.id, {
      updates: this.unwritten,
      by: this.writtenBy,
      search: isDeepStrictEqual(text, this.indexed) ? undefined : text,
    })
    if (rows !== undefined) this.indexed = text || (this.loaded ? this.indexed : undefined)
    return rows
  }

  private tellSaved(): void {
    // Without a document there is no state vector to tell. It is told once there is one.
    this.owed = !this.loaded
    if (!this.loaded) return
    const stateVector = Y.encodeStateVector(this.doc)
    this.tell((listener) => listener.saved?.(this.seq, stateVector))
  }

  private foldIfSound(): void {
    if (!this.loaded) return
    this.guard("Looking at the tree", () => {
      if (findBreaks(this.doc).length === 0) this.fold()
    })
  }

  private fold(): void {
    if (!this.rows) return
    try {
      foldParts(this.db, this.id, this.doc)
      this.rows = 0
    } catch (error) {
      logger.warn(`Note ${this.id} could not be folded: ${String(error)}`)
    }
  }

  /* ── The one way in ─────────────────────────────────────────────────────── */

  /**
   * Applies an update and looks at what it added. What may not be there is taken out again by loading the note afresh,
   * before anybody has been told of it or any of it is written.
   */
  private admit(update: Uint8Array, source: Source): Admitted {
    if (!source.code && update.length > MAX_UPDATE_BYTES) return { refused: "large" }
    const decoded = this.decode(update)
    if (!decoded) return { refused: "unreadable" }
    const fit = fitOf(this.doc, decoded)
    if (fit === "waits") return { waiting: true }
    const writers = newWriters(this.doc, decoded)
    const over = this.overBounds(decoded, source, writers)
    if (over) return { refused: over }
    const admitted = this.letIn(update, decoded, source, fit === "new")
    if ("seq" in admitted) this.count(source.from, writers)
    return admitted
  }

  private letIn(update: Uint8Array, decoded: Decoded, source: Source, allNew: boolean): Admitted {
    const late = this.watchFor(source, update)
    // The mark is for the update as the page made it: not for part of it, nor for what Yjs does after it.
    const applied = source.partOf
      ? this.integratePart(update, decoded, source.partOf)
      : this.integrateRecorded(update, decoded, late, allNew && !!source.page?.oneAction)
    const refused = this.settle(applied, source)
    if (!refused) return { seq: this.seq, added: applied.added, changed: applied.made.length > 0, late }
    if (late) this.closeRecord(late)
    return { refused }
  }

  private count(from: Listener | undefined, writers: number): void {
    if (from) this.brought.set(from, (this.brought.get(from) ?? 0) + writers)
  }

  /** Why an update that fits is not to be applied at all, if it is not. */
  private overBounds(decoded: Decoded, { code, from }: Source, writers: number): Refusal | undefined {
    if (isPiecemeal(decoded)) return "unreadable"
    // A page brings a writer of its own. Code has one for each load, and is not refused for what others have done.
    if (code || !writers) return undefined
    if (this.doc.store.clients.size + writers > MAX_WRITERS) return "worn"
    return writers + ((from && this.brought.get(from)) ?? 0) > MAX_NEW_WRITERS ? "unreadable" : undefined
  }

  /** Keeps what was applied, or takes it out again and says why. */
  private settle(applied: Integrated, source: Source): Refusal | undefined {
    const tooLarge = this.grow(applied) && !source.unbounded
    const problem = applied.problem ?? (tooLarge ? "large" : undefined)
    // A write by code that could not be kept has been taken out already.
    if (!problem) return this.keep(applied, source)
    this.startAgain()
    return problem
  }

  /**
   * `integrate`, with each of its transactions given to the recorder. The first is the update itself: only it carries
   * the page's mark, and what it took out unseen is asked before the recorder has it. A fault in either gives up the
   * step for late words, never the update.
   */
  private integrateRecorded(update: Uint8Array, decoded: Decoded, late: Late | undefined, marked: boolean): Integrated {
    if (!late) return integrate(this.doc, update, decoded)
    let first = true
    return integrate(this.doc, update, decoded, (tr) => {
      const own = first
      first = false
      if (late.failed) return
      late.failed = true
      this.guard("Recording an update for words that arrive late", () => {
        if (own) late.taken = takenOut(tr, update)
        const options: RecordOptions = { oneAction: own && marked, unseen: own ? late.taken.unseen : undefined }
        late.recorder.add(tr, options)
        late.failed = false
      })
    })
  }

  /**
   * `integrate`, for a write that is part of a page's change, which its recorder has the start of. One that is refused
   * leaves that record naming what the note never got, which an undo does not find and passes over.
   */
  private integratePart(update: Uint8Array, decoded: Decoded, { late, copied }: NonNullable<Source["partOf"]>): Integrated {
    let first = true
    return integrate(this.doc, update, decoded, (tr) => {
      const options: RecordOptions = { copied: first ? copied : [] }
      first = false
      if (late.failed) return
      late.failed = true
      this.guard("Recording words that arrived late", () => {
        late.recorder.add(tr, options)
        late.failed = false
      })
    })
  }

  private closeRecord({ recorder }: Late): void {
    this.guard("Closing the record of an update", () => void recorder.close())
  }

  /** Nothing for what is not an update, or is past the bounds. */
  private decode(update: Uint8Array): Decoded | undefined {
    try {
      return decodeBounded(update)
    } catch {
      return undefined
    }
  }

  /** For a page's update, when there is a step for late words: what it will be given. */
  private watchFor(source: Source, update: Uint8Array): Late | undefined {
    if (!source.page || !this.options.afterUpdate) return undefined
    const taken: Taken = { late: [], unseen: new Set() }
    // Trimmed to what is new with its list of deletions left whole: that list is what the sender removed, and what tells
    // apart what it took out unseen. Never the document's own emitted update, which lists all that was deleted.
    return { update: Y.diffUpdate(update, Y.encodeStateVector(this.doc)), taken, recorder: new ChangeRecorder() }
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

  /**
   * Holds what was applied until it is written, and tells of it. What code wrote is written first. Answers with why it
   * could not be kept, if it could not.
   */
  private keep({ made, tree }: Integrated, source: Source): Refusal | undefined {
    if (!made.length) {
      this.owed = true
      this.scheduleWrite()
      return undefined
    }
    this.warnIfWorn()
    const [waiting, writer] = [this.unwritten.length, this.writtenBy]
    this.unwritten.push(...made)
    if (source.by) this.writtenBy = nameOf(source.by)
    const seq = ++this.seq
    if (!source.code) this.scheduleWrite()
    else if (this.batch) {
      this.batch.told.push(...made.map((part) => ({ part, from: source.from, seq })))
      this.batch.tree ||= tree
      return undefined
    } else if (!this.write(false)) {
      this.takeBack(waiting, writer, seq - 1)
      return "busy"
    }
    if (this.gone) return "gone"
    for (const part of made) this.tell((listener) => listener.changed?.(part, source.from, seq))
    if (source.code) this.tellSaved()
    if (tree && !this.gone) this.treeChanged()
    return undefined
  }

  /** Takes out what the database would not have, leaving what was waiting before it. */
  private takeBack(waiting: number, writer: string | undefined, seq: number): void {
    this.unwritten.length = waiting
    this.writtenBy = writer
    this.seq = seq
    this.startAgain()
  }

  /**
   * Commits what code writes in `work` in one transaction with what is waiting, a page's update among it, so that a
   * gateway killed on the way has neither or both. Listeners hear of the writes after that. False if the database would
   * not take them: none of them is in the note then, and what was waiting still is.
   */
  private together(work: () => void): boolean {
    const [waiting, writer, seq] = [this.unwritten.length, this.writtenBy, this.seq]
    const batch: Batch = { told: [], tree: false }
    this.batch = batch
    try {
      work()
    } finally {
      this.batch = undefined
    }
    if (this.gone || !batch.told.length) return !this.gone
    if (!this.write(false)) {
      this.takeBack(waiting, writer, seq)
      return false
    }
    if (this.gone) return false
    for (const { part, from, seq } of batch.told) this.tell((listener) => listener.changed?.(part, from, seq))
    this.tellSaved()
    if (batch.tree && !this.gone) this.treeChanged()
    return true
  }

  private treeChanged(): void {
    if (this.lookLater) this.lookLater.tree = true
    else this.lookAtTree()
  }

  private warnIfWorn(): void {
    const writers = this.doc.store.clients.size
    if (this.warned || writers < NEARLY_WORN) return
    this.warned = true
    logger.warn(`Note ${this.id} has had ${writers} of the ${MAX_WRITERS} writers it may have; a copy of it starts afresh`)
  }

  /** From the database and what is waiting to be written, neither of which has the refused update. */
  private startAgain(): void {
    this.loaded?.destroy()
    this.loaded = undefined
    this.ready()
  }

  /**
   * Whether the note has its document, which is loaded now if it lacks it. A load that fails keeps what is not on the
   * disk and whoever listens, and is tried again. Only a note that is not there any more is discarded.
   */
  private ready(): boolean {
    if (this.loaded) return true
    if (this.gone) return false
    try {
      this.load()
    } catch (error) {
      if (error instanceof NoSuchNote) this.discard()
      else this.loadLater(error)
      return false
    }
    clearTimeout(this.loadTimer)
    this.loadTimer = undefined
    this.loadAfter = WRITE_AGAIN_MS
    // For what was written, or is owed word of it, while there was no document.
    this.scheduleWrite()
    return true
  }

  private loadLater(error: unknown): void {
    logger.warn(`Note ${this.id} could not be loaded again: ${String(error)}`)
    if (this.loadTimer) return
    this.loadTimer = setTimeout(() => {
      this.loadTimer = undefined
      if (this.ready()) this.guard("Applying what waited", () => this.applyWaiting())
    }, this.loadAfter)
    this.loadTimer.unref()
    this.loadAfter = Math.min(2 * this.loadAfter, KEEP_MS)
  }

  /** Why nothing can be done with the note just now, if nothing can. */
  private unavailable(): "gone" | "busy" | undefined {
    if (this.ready()) return undefined
    return this.gone ? "gone" : "busy"
  }

  /** Runs what a caller gave, whose failure is not the note's. */
  private guard(what: string, work: () => void): void {
    try {
      work()
    } catch (error) {
      logger.warn(`${what} of note ${this.id} failed: ${String(error)}`)
    }
  }

  private tell(what: (listener: Listener) => void): void {
    for (const listener of this.listeners.keys()) this.guard("A listener", () => what(listener))
  }

  /** Runs `work` on a copy and lets what it wrote in through `admit`. */
  private commit<T>(source: Source, work: (copy: Y.Doc) => T): { admitted: Admitted; result: T } {
    const copy = copyOf(this.doc)
    copy.clientID = this.writer
    const made: Uint8Array[] = []
    copy.on("update", (part: Uint8Array) => made.push(part))
    // In one transaction, so that what it wrote comes as one compact update.
    const result = copy.transact(() => work(copy))
    const admitted = made.length
      ? this.admit(Y.mergeUpdates(made), { ...source, code: true })
      : { seq: this.seq, added: [], changed: false }
    return { admitted, result }
  }

  /* ── Pages ──────────────────────────────────────────────────────────────── */

  stateVector(): Uint8Array {
    this.ready()
    return Y.encodeStateVector(this.doc)
  }

  diff(stateVector?: Uint8Array): Uint8Array {
    this.ready()
    return Y.encodeStateAsUpdate(this.doc, stateVector)
  }

  listen(listener: Listener, by?: Author): () => void {
    this.listeners.set(listener, by)
    return () => {
      this.listeners.delete(listener)
      this.forgetWaiting(listener)
    }
  }

  apply(update: Uint8Array, by: Author, how: Arrival): Applied {
    // A later update of a refused page may only delete, and so fit: after `paste, cut` the cut alone would be applied.
    const refused = how.from && this.turnedAway.get(how.from)
    if (refused) return { refused }
    const unavailable = this.unavailable()
    if (unavailable) {
      this.turnAway(how.from, unavailable)
      return { refused: unavailable }
    }
    const admitted = this.admit(update, this.pageSource(by, how))
    if ("waiting" in admitted) {
      this.wait(update, by, how)
      return admitted
    }
    if ("refused" in admitted) {
      this.turnAway(how.from, admitted.refused)
      return admitted
    }
    this.arrived(by, admitted)
    this.applyWaiting()
    return { seq: admitted.seq }
  }

  private pageSource(by: Author, how: Arrival): Source {
    return { by, from: how.from, page: { oneAction: how.oneAction ?? false } }
  }

  private forgetWaiting(from: Listener | undefined): void {
    this.waiting = this.waiting.filter(({ how }) => how.from !== from)
  }

  private turnAway(from: Listener | undefined, why: Refusal): void {
    if (from) this.turnedAway.set(from, why)
    this.forgetWaiting(from)
  }

  private wait(update: Uint8Array, by: Author, how: Arrival): void {
    const theirs = this.waiting.filter((held) => held.how.from === how.from)
    const size = theirs.reduce((sum, held) => sum + held.update.length, update.length)
    if (theirs.length >= MAX_WAITING || size > MAX_WAITING_BYTES) return
    if (theirs.some((held) => Buffer.compare(held.update, update) === 0)) return
    const lacks = unmet(this.doc, needsOf(decodeBounded(update)))
    if (lacks.length <= MAX_WAITED_FOR) this.waiting.push({ update, by, how, lacks })
  }

  /** What has arrived stays, so what is met is struck off and not asked again. */
  private isDue({ lacks }: Held): boolean {
    while (lacks.length && Y.getState(this.doc.store, lacks.at(-1)![0]) >= lacks.at(-1)![1]) lacks.pop()
    return !lacks.length
  }

  /** Applies, each by itself, whatever now has what it needs. */
  private applyWaiting(): void {
    const later = (this.lookLater = { tree: false })
    try {
      for (let i = 0; i < this.waiting.length && this.loaded; i++) {
        if (!this.isDue(this.waiting[i])) continue
        const [held] = this.waiting.splice(i, 1)
        this.applyHeld(held)
        i = -1
      }
    } finally {
      this.lookLater = undefined
    }
    if (later.tree && this.loaded) this.lookAtTree()
  }

  private applyHeld({ update, by, how }: Held): void {
    let may = !how.may
    this.guard("Asking whether an update that waited may be applied", () => void (may ||= how.may!()))
    if (!may) return
    const admitted = this.admit(update, this.pageSource(by, how))
    if ("waiting" in admitted) return
    if ("refused" in admitted) this.turnAway(how.from, admitted.refused)
    else this.arrived(by, admitted)
    const result = "seq" in admitted ? { seq: admitted.seq } : admitted
    this.guard("A caller told of an update that waited", () => how.applied?.(result))
  }

  /**
   * The step for words that arrive late. Run too for an update that changed nothing but names something deleted: the note
   * may have dropped that already, and hold a copy of it. Its failure never costs the update, which is in already.
   */
  private arrived(by: Author, { added, changed, late }: Done): void {
    if (!late) return
    if (!late.failed && !this.gone && (changed || namesDeletions(late.update))) {
      this.guard("Moving words that arrived late", () => this.moveLate(by, added, late))
    }
    this.closeRecord(late)
  }

  private moveLate(by: Author, added: Span[], late: Late): void {
    const { update, taken, recorder } = late
    const records = (): Recorded[] => [{ by, record: recorder.record() }]
    const aftermath: Aftermath | undefined = this.options.afterUpdate!(
      { noteId: this.id, doc: this.doc, update, added, taken, by, records })
    if (!aftermath) return
    const { writes, complete } = aftermath
    const failed: Unplaced[] = []
    const kept = this.together(() => {
      for (const one of writes) {
        if (this.gone) return
        if (!this.writeLate(one, late)) failed.push(...(one.otherwise ?? []))
      }
    })
    const unplaced = [...aftermath.unplaced, ...(kept ? failed : writes.flatMap((one) => one.otherwise ?? []))]
    if (complete && !this.gone) recorder.complete(complete(this.doc))
    this.tellUnplaced(unplaced)
  }

  /** False if the write is not in the note. One that fails does not cost those after it, or what is said of them. */
  private writeLate({ by, write, own }: Aftermath["writes"][number], late: Late): boolean {
    let written = false
    this.guard("Writing words that arrived late", () => {
      const partOf = own ? { late, copied: [] as Copy[] } : undefined
      const { admitted } = this.commit({ by, unbounded: true, partOf }, (copy) => {
        const { copies } = write(copy)
        if (partOf) partOf.copied = copies
      })
      written = !("refused" in admitted)
      if ("refused" in admitted) logger.warn(`Words that arrived late in note ${this.id} were not moved: ${admitted.refused}`)
    })
    return written
  }

  /** Each to whoever typed it, and to nobody else. */
  private tellUnplaced(items: readonly Unplaced[]): void {
    for (const [listener, who] of this.listeners) {
      const theirs = items.filter(({ by }) => isDeepStrictEqual(by, who))
      if (theirs.length) this.guard("A listener", () => listener.unplaced?.(theirs))
    }
  }

  /* ── The tree ───────────────────────────────────────────────────────────── */

  /**
   * One person's action can arrive in two halves, so a break is mended only if it is still there, unchanged, a while
   * after it was first seen.
   */
  private lookAtTree(): void {
    this.guard("Looking at the tree", () => {
      const breaks = findBreaks(this.doc)
      if (!breaks.length) {
        clearTimeout(this.repairTimer)
        this.repairTimer = undefined
        this.releaseWaiters()
        return
      }
      this.repairTimer ??= setTimeout(() => this.lookAgain(breaks), SOUND_WITHIN_MS)
      this.repairTimer.unref()
    })
  }

  /** From a timer, where nothing catches. A repair that fails is tried again when the tree next changes. */
  private lookAgain(earlier: Break[]): void {
    this.repairTimer = undefined
    // Looked at again when it is loaded.
    if (!this.loaded) return
    this.guard("Mending the tree", () => {
      const still = stillBroken(earlier, findBreaks(this.doc))
      if (still.length) this.mend(still)
      this.lookAtTree()
    })
  }

  private mend(breaks: Break[]): void {
    this.commit({ unbounded: true }, (copy) => void repairTree(copy, breaks))
  }

  private releaseWaiters(): void {
    for (const release of this.whenSound) release()
    this.whenSound.clear()
  }

  /** Resolves once the tree is sound, or after 2 seconds. */
  private sound(): Promise<void> {
    if (!this.ready() || findBreaks(this.doc).length === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.whenSound.delete(done)
        resolve()
      }
      const timer = setTimeout(done, SOUND_WITHIN_MS)
      this.whenSound.add(done)
    })
  }

  /** Holds the note while `work` waits for a sound tree and runs. */
  private async whenSettled<T>(work: () => T): Promise<T> {
    this.hold()
    try {
      await this.sound()
      return work()
    } finally {
      this.unhold()
    }
  }

  /* ── Code ───────────────────────────────────────────────────────────────── */

  read<T>(work: (copy: Y.Doc) => T): Promise<T> {
    return this.whenSettled(() => {
      if (this.gone) throw new Error(`Note ${this.id} has been let go`)
      const copy = copyOf(this.doc)
      // Still broken after the wait: the copy is mended, and the note is left to mend itself.
      if (findBreaks(copy).length) repairTree(copy)
      return work(copy)
    })
  }

  writeByCode<T>(by: Author, work: (copy: Y.Doc) => Written<T>): Promise<Applied & { result?: T }> {
    return this.whenSettled(() => {
      const unavailable = this.unavailable()
      if (unavailable) return { refused: unavailable }
      // A save of a mended copy would carry the mending as part of its change.
      if (findBreaks(this.doc).length) return { refused: "busy" as const }
      const { admitted, result } = this.commit({ by }, work)
      if ("seq" in admitted) return { seq: admitted.seq, result: result.result }
      // What was forked from the note needs nothing the note lacks.
      return "waiting" in admitted ? { refused: "unreadable" as const } : admitted
    })
  }
}

/** One caller's hold on a note. */
class Hold implements LiveNote {
  private released = false
  private readonly off = new Set<() => void>()

  constructor(private readonly held: Note) {
    held.hold()
  }

  private get note(): Note {
    this.check()
    if (this.held.gone) throw new Error(`Note ${this.held.id} has been let go`)
    return this.held
  }

  private check(): void {
    if (this.released) throw new Error(`This hold on note ${this.held.id} has been released`)
  }

  get id(): string {
    return this.held.id
  }

  stateVector = (): Uint8Array => this.note.stateVector()
  diff = (stateVector?: Uint8Array): Uint8Array => this.note.diff(stateVector)

  listen(listener: Listener, by?: Author): () => void {
    const off = this.note.listen(listener, by)
    this.off.add(off)
    return off
  }

  apply = (update: Uint8Array, by: Author, how: Arrival = {}): Applied => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.apply(update, by, how)
  }

  read = async <T>(work: (copy: Y.Doc) => T): Promise<T> => this.note.read(work)

  write = async <T>(by: Author, work: (copy: Y.Doc) => Written<T>): Promise<Applied & { result?: T }> => {
    this.check()
    return this.held.gone ? { refused: "gone" } : this.held.writeByCode(by, work)
  }

  release(): void {
    if (this.released) return
    this.released = true
    for (const off of this.off) off()
    if (!this.held.gone) this.held.unhold()
  }
}

export function createLiveNotes(db: Database, given: LiveOptions = {}): LiveNotes {
  const options: LiveOptions = { afterUpdate: forwardLate, ...given }
  const notes = new Map<string, Note>()
  return {
    open(noteId) {
      let note = notes.get(noteId)
      if (!note) {
        note = new Note(db, noteId, options, () => notes.delete(noteId))
        notes.set(noteId, note)
      }
      return new Hold(note)
    },
    discard(noteId) {
      notes.get(noteId)?.discard()
    },
    close() {
      for (const note of [...notes.values()]) note.end()
    },
  }
}
