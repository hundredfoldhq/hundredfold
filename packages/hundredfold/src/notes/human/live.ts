/**
 * The gateway's one live copy of each open note (specs/025-notes-canvas: plan.md P4). Every write to a note goes through
 * here: it is checked, held in memory, written to the database within a quarter of a second and told to whoever listens.
 *
 * THIS MODULE DOES NOT DECIDE WHO MAY REACH A NOTE. A caller asks `access.ts` before it opens one, and again before
 * each thing it does with it.
 *
 * The document never leaves this module: a caller is given its bytes, or a copy. That is what makes `admit` the one way
 * in, and what it refuses (`live-check.ts`) cannot be gone round. It keeps no deleted text, and it never holds an update
 * Yjs could not integrate, which it would keep uncollected. So what a page is sent never contains removed words.
 */
import type { Database } from "better-sqlite3"
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import { logger } from "../../shared/logger.js"
import type { Span } from "./change-types.js"
import { addedIsSound, documentIsSound, itemsBetween, needsMore } from "./live-check.js"
import { foldParts, searchText, storedParts, writeParts, type SearchText } from "./live-store.js"
import type {
  AfterUpdate, Applied, Arrival, Author, Listener, LiveNote, LiveNotes, Refusal, Written,
} from "./live-types.js"
import { findBreaks, repairTree, stillBroken, type Break } from "./repair.js"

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
const MAX_TEXT_BYTES = 2 * 1024 * 1024
/** Updates that wait for something are kept in memory alone, and only so many of them. */
const MAX_WAITING = 256
const MAX_WAITING_BYTES = 8 * 1024 * 1024

export interface LiveOptions {
  afterUpdate?: AfterUpdate
}

/** Why something is being written. A repair is the gateway's own and nobody's. */
interface Source {
  by?: Author
  from?: unknown
}

interface Held {
  update: Uint8Array
  by: Author
  how: Arrival
}

type Admitted = { seq: number; added: Span[] } | { waiting: true } | { refused: Refusal }

const nameOf = (by: Author): string => ("person" in by ? by.person : (by.agent ?? ""))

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
  /** Whether it could have changed which block is listed where. */
  tree: boolean
  problem?: Refusal
}

/** Applies an update that needs nothing more, and says what became of it. */
function integrate(doc: Y.Doc, update: Uint8Array): Integrated {
  const applied: Integrated = { made: [], added: [], grown: 0, tree: false }
  // Yjs may follow an update with a transaction of its own, to tidy formatting: all of them count as this one.
  const check = (tr: Y.Transaction): void => {
    if (applied.problem) return
    if (!addedIsSound(tr.doc, tr.beforeState, tr.afterState)) applied.problem = "id"
    const measured = measure(tr)
    applied.added.push(...measured.added)
    applied.grown += measured.grown
    applied.tree ||= touchesTree(tr)
  }
  const keep = (part: Uint8Array): void => void applied.made.push(part)
  doc.on("afterTransaction", check)
  doc.on("update", keep)
  try {
    Y.applyUpdate(doc, update)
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
  // A dependency `needsMore` cannot see, as two items that each need the other.
  if (doc.store.pendingStructs || doc.store.pendingDs) return "unreadable"
  return [...doc.share.keys()].some((name) => name !== "blocks") ? "id" : undefined
}

class Note {
  private doc!: Y.Doc
  private textSize = 0
  /** The client id of what the gateway writes, so that each write does not add one more to the state vector. */
  private readonly writer = new Y.Doc().clientID
  private readonly listeners = new Map<Listener, Author | undefined>()
  /** Changes applied since the last write to the database. */
  private unwritten: Uint8Array[] = []
  private writtenBy?: string
  private seq = 0
  private rows = 0
  private indexed?: SearchText
  private waiting: Held[] = []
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
    this.indexed = searchText(this.doc)
  }

  /* ── Loading and letting go ─────────────────────────────────────────────── */

  private load(): void {
    const stored = storedParts(this.db, this.id)
    if (!stored) throw new Error(`There is no note ${this.id}`)
    const doc = new Y.Doc()
    for (const part of [...stored.state, ...stored.log, ...this.unwritten]) Y.applyUpdate(doc, part)
    doc.getMap("blocks")
    if (!documentIsSound(doc)) {
      doc.destroy()
      throw new Error(`Note ${this.id} holds something a note may not`)
    }
    this.doc = doc
    this.rows = stored.log.length
    this.textSize = textSize(doc)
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
    if (this.write() && findBreaks(this.doc).length === 0) this.fold()
    this.drop()
  }

  /** Lets go without writing anything. */
  drop(): void {
    this.gone = true
    clearTimeout(this.writeTimer)
    clearTimeout(this.repairTimer)
    clearTimeout(this.letGoTimer)
    this.unwritten = []
    this.waiting = []
    this.listeners.clear()
    this.releaseWaiters()
    this.doc.destroy()
    this.forget()
  }

  /* ── The disk ───────────────────────────────────────────────────────────── */

  private scheduleWrite(after = WRITE_AFTER_MS): void {
    this.writeTimer ??= setTimeout(() => this.write(), after)
  }

  /** False if it could not be written, in which case it is tried again. */
  private write(): boolean {
    clearTimeout(this.writeTimer)
    this.writeTimer = undefined
    if (!this.unwritten.length) return true
    try {
      const text = searchText(this.doc)
      const written = writeParts(this.db, this.id, {
        update: Y.mergeUpdates(this.unwritten),
        by: this.writtenBy,
        search: isDeepStrictEqual(text, this.indexed) ? undefined : text,
      })
      if (!written) {
        this.drop()
        return true
      }
      this.indexed = text
    } catch (error) {
      logger.warn(`Note ${this.id} could not be written: ${String(error)}`)
      this.scheduleWrite(WRITE_AGAIN_MS)
      return false
    }
    this.unwritten = []
    this.writtenBy = undefined
    this.rows++
    const stateVector = Y.encodeStateVector(this.doc)
    this.tell((listener) => listener.saved?.(this.seq, stateVector))
    if (this.rows >= FOLD_AT_ROWS && findBreaks(this.doc).length === 0) this.fold()
    return true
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
    try {
      if (needsMore(this.doc, update)) return { waiting: true }
    } catch {
      return { refused: "unreadable" }
    }
    const applied = integrate(this.doc, update)
    const problem = applied.problem ?? (this.isTooLarge(applied.grown) ? "large" : undefined)
    if (problem) {
      this.startAgain()
      return { refused: problem }
    }
    if (applied.made.length) this.keep(applied, source)
    return { seq: this.seq, added: applied.added }
  }

  private isTooLarge(grown: number): boolean {
    return grown > 0 && this.textSize + grown > MAX_TEXT_BYTES
  }

  /** Holds what was applied until it is written, and tells of it. */
  private keep({ made, grown, tree }: Integrated, source: Source): void {
    this.textSize += grown
    this.unwritten.push(...made)
    if (source.by) this.writtenBy = nameOf(source.by)
    const seq = ++this.seq
    this.scheduleWrite()
    for (const part of made) this.tell((listener) => listener.changed?.(part, source.from, seq))
    if (tree && !this.gone) this.lookAtTree()
  }

  /** From the database and what is waiting to be written, neither of which has the refused update. */
  private startAgain(): void {
    this.doc.destroy()
    try {
      this.load()
    } catch (error) {
      // Purged or unreadable since: nothing of it can be served.
      logger.warn(`Note ${this.id} could not be loaded again: ${String(error)}`)
      this.drop()
    }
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
    const result = work(copy)
    const admitted = made.length ? this.admit(Y.mergeUpdates(made), source) : { seq: this.seq, added: [] }
    return { admitted, result }
  }

  /* ── Pages ──────────────────────────────────────────────────────────────── */

  stateVector(): Uint8Array {
    return Y.encodeStateVector(this.doc)
  }

  diff(stateVector?: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc, stateVector)
  }

  listen(listener: Listener, by?: Author): () => void {
    this.listeners.set(listener, by)
    return () => void this.listeners.delete(listener)
  }

  apply(update: Uint8Array, by: Author, how: Arrival): Applied {
    const admitted = this.admit(update, { by, from: how.from })
    if ("waiting" in admitted) {
      this.wait({ update, by, how })
      return admitted
    }
    if ("refused" in admitted) return admitted
    this.arrived(update, by, admitted.added)
    this.applyWaiting()
    return { seq: admitted.seq }
  }

  private wait(held: Held): void {
    this.waiting.push(held)
    let size = this.waiting.reduce((sum, { update }) => sum + update.length, 0)
    while (this.waiting.length > MAX_WAITING || size > MAX_WAITING_BYTES) size -= this.waiting.shift()!.update.length
  }

  /** Applies, each by itself, whatever now has what it needs. */
  private applyWaiting(): void {
    for (let i = 0; i < this.waiting.length && !this.gone; i++) {
      const { update, by, how } = this.waiting[i]
      const admitted = this.admit(update, { by, from: how.from })
      if ("waiting" in admitted) continue
      this.waiting.splice(i, 1)
      if ("seq" in admitted) this.arrived(update, by, admitted.added)
      this.guard("A caller told of a waiting update", () => how.applied?.("seq" in admitted ? { seq: admitted.seq } : admitted))
      i = -1
    }
  }

  /**
   * The step for words that arrive late. Not run for an update that added nothing, so that nothing is moved twice. Its
   * failure never costs the update, which is in already.
   */
  private arrived(update: Uint8Array, by: Author, added: Span[]): void {
    const after = this.options.afterUpdate
    if (!after || this.gone || !added.length) return
    this.guard("Moving words that arrived late", () => {
      const write = after({ noteId: this.id, doc: this.doc, update, added, by, records: () => [] })
      if (write) this.commit({ by }, write)
    })
  }

  /* ── The tree ───────────────────────────────────────────────────────────── */

  /**
   * One person's action can arrive in two halves, so a break is mended only if it is still there, unchanged, a while
   * after it was first seen.
   */
  private lookAtTree(): void {
    const breaks = findBreaks(this.doc)
    if (!breaks.length) {
      clearTimeout(this.repairTimer)
      this.repairTimer = undefined
      this.releaseWaiters()
      return
    }
    this.repairTimer ??= setTimeout(() => this.lookAgain(breaks), SOUND_WITHIN_MS)
    this.repairTimer.unref()
  }

  private lookAgain(earlier: Break[]): void {
    this.repairTimer = undefined
    const still = stillBroken(earlier, findBreaks(this.doc))
    if (still.length) this.mend(still)
    this.lookAtTree()
  }

  private mend(breaks: Break[]): void {
    this.commit({}, (copy) => void repairTree(copy, breaks))
  }

  private releaseWaiters(): void {
    for (const release of this.whenSound) release()
    this.whenSound.clear()
  }

  /** Resolves once the tree is sound, or after 2 seconds. */
  private sound(): Promise<void> {
    if (findBreaks(this.doc).length === 0) return Promise.resolve()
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
      if (this.gone) throw new Error(`Note ${this.id} has been let go`)
      return work()
    } finally {
      this.unhold()
    }
  }

  /* ── Code ───────────────────────────────────────────────────────────────── */

  read<T>(work: (copy: Y.Doc) => T): Promise<T> {
    return this.whenSettled(() => {
      const copy = copyOf(this.doc)
      // Still broken after the wait: the copy is mended, and the note is left to mend itself.
      if (findBreaks(copy).length) repairTree(copy)
      return work(copy)
    })
  }

  writeByCode<T>(by: Author, work: (copy: Y.Doc) => Written<T>): Promise<Applied & { result?: T }> {
    return this.whenSettled(() => {
      const breaks = findBreaks(this.doc)
      if (breaks.length) this.mend(breaks)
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
    if (this.released || this.held.gone) throw new Error(`Note ${this.held.id} has been let go`)
    return this.held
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

  apply = (update: Uint8Array, by: Author, how: Arrival = {}): Applied => this.note.apply(update, by, how)

  read = async <T>(work: (copy: Y.Doc) => T): Promise<T> => this.note.read(work)

  write = async <T>(by: Author, work: (copy: Y.Doc) => Written<T>): Promise<Applied & { result?: T }> =>
    this.note.writeByCode(by, work)

  release(): void {
    if (this.released) return
    this.released = true
    for (const off of this.off) off()
    if (!this.held.gone) this.held.unhold()
  }
}

export function createLiveNotes(db: Database, options: LiveOptions = {}): LiveNotes {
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
      notes.get(noteId)?.drop()
    },
    close() {
      for (const note of [...notes.values()]) note.end()
    },
  }
}
