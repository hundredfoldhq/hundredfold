/**
 * The interface of a human note's live document (specs/025-notes-canvas: FR-007, 008, 012, 014, 017, 021, plan.md P4
 * and P5). The live connection, the routes, the agents' tools and the forwarding of late words are built on it.
 *
 * Nothing here decides who may reach a note. `access.ts` does, and a caller asks it first, every time.
 */
import type * as Y from "yjs"
import type { Span, ChangeRecord, Left } from "./change-types.js"
import type { Completion, Stated } from "./change-record.js"
import type { Taken } from "./taken-out.js"

export type { Taken }

/**
 * Who made something, as the caller knows it: from the connection, the signed-in account or the chat. It is never read
 * out of an update. `person` is a slot, `@operator` or `user:<id>`.
 */
export type Author = { person: string } | { agent: string | null; sessionId: string }

/** `made` is a note's first content. */
export type WriteKind = "edit" | "made"

/**
 * One gateway has one of these. Nothing is loaded and nothing runs until a note is opened.
 */
export interface LiveNotes {
  /**
   * The note's one live document, loaded now if it is not. It stays loaded until everybody who opened it has released
   * it and a quiet minute has passed. Throws for a note with no row, for a purged one, and if it cannot be read.
   */
  open(noteId: string): LiveNote
  /** A purged note: dropped from memory, and nothing of it is written again. */
  discard(noteId: string): void
  /** Writes what is waiting and lets every note go. For shutdown. */
  close(): void
}

export interface LiveNote {
  readonly id: string

  /* ── A page ─────────────────────────────────────────────────────────────── */

  /** As `diff` and `read`, throws while the database keeps the note from being loaded. */
  stateVector(): Uint8Array
  /** What a page with this state vector lacks, or all of it: the document, which holds no deleted text. Never the log. */
  diff(stateVector?: Uint8Array): Uint8Array
  /**
   * Told of every change from now on. `by` says whose connection this is, if it is a person's: late words of theirs that
   * could not be placed are told to it, and when their last one goes, their change ends. Answers with what takes the listener off again, which also drops what is waiting from it.
   */
  listen(listener: Listener, by?: Author): () => void
  /** A page's update. */
  apply(update: Uint8Array, by: Author, how?: Arrival): Applied

  /* ── Code ───────────────────────────────────────────────────────────────── */

  /**
   * Waits for a sound tree, 2 seconds at most, and gives `work` a copy of the note, mended if it is still broken then.
   * Writing to the copy does nothing. Access may have been taken away during the wait: `work` asks `access.ts` again.
   */
  read<T>(work: (copy: Y.Doc) => T): Promise<T>
  /**
   * A change by code, such as an agent's save. Waits as `read` does, and is turned away as `busy` if the tree is still
   * broken then. Otherwise runs `work` on a copy, at once, so that what it reads is what it changes. What it writes is
   * checked like a page's update, is one change, and is committed before any listener hears of it. It may answer with
   * the copies of text it made, for undo. If it throws, nothing has changed. Access may have been taken away, or the note
   * locked, during the wait: `work` asks `access.ts` again, and throws.
   */
  write<T>(by: Author, work: (copy: Y.Doc) => Written<T>, kind?: WriteKind): Promise<Applied & { result?: T }>

  /** Lets go of this hold. The handle is not used after it. */
  release(): void
}

export interface Written<T> {
  result: T
  stated?: Stated
}

export interface Arrival {
  /** The page's mark: the update holds what one thing a person did made, and nothing else (P5). */
  oneAction?: boolean
  /**
   * The listener of the connection it came on. Handed back with the change, so that a connection is not sent its own,
   * and what waits from a connection is dropped when its listener goes.
   */
  from?: Listener
  /** For an update that has to wait: asked right before it is applied. False drops it. */
  may?: () => boolean
  /** For an update that had to wait: called once, if it is applied or refused. */
  applied?: (result: { seq: number } | { refused: Refusal }) => void
}

export type Applied =
  /** Applied. It is committed once a listener is told `saved` with this number or a later one. */
  | { seq: number }
  /**
   * It needs something the note does not have yet. It is not in the document, is not stored and is sent to nobody. It is
   * applied by itself, with its own mark, when what it needs arrives; listeners then hear of it as of any other. Only so
   * much is held for one connection, the same update once, and none that lacks what very many writers wrote. What is not held, or is dropped, the page still has, as it
   * has not been told that it is saved.
   */
  | { waiting: true }
  | { refused: Refusal }

/**
 * Nothing of a refused update is kept, and nothing more is taken from the connection it came on: a later update can
 * build on it, or delete what it was to replace. Each is answered with the same refusal. The connection is closed, and
 * the page reloads before it writes again.
 *
 * - `id`: a block or canvas element with an id outside letters, digits, `-` and `_`, or a shape the document may not have.
 * - `large`: it makes a note bigger that would then hold more than 2 MB of words, or take more than 8 MB stored, or it is a
 *   page's update of more than 4 MB.
 * - `worn`: it is from a new writer, and the note has had the 20,000 it may have. Making it smaller does not help: what
 *   helps is a copy of it (`copyContent`), which starts afresh. It can still be read and restored, and code and the pages
 *   that have written to it already still write.
 * - `unreadable`: not an update, or one past what an update or a note may be made of (`live-bounds.ts`).
 * - `gone`: the note was discarded, or let go at shutdown.
 * - `busy`: the database failed, or, for code's write, the tree is broken. Nothing is lost: try again shortly. A page keeps
 *   its document, and what the note lacks of it is sent when it connects again.
 */
export type Refusal = "id" | "large" | "worn" | "unreadable" | "gone" | "busy"

export interface Listener {
  /**
   * A change to the document, at once: a page's update, code's, a repair's, an undo's, forwarded words. It is what the
   * document made of it, never the bytes that came in.
   */
  changed?(update: Uint8Array, from: Listener | undefined, seq: number): void
  /**
   * Everything applied up to `seq` is committed to the database, and outlives the gateway being killed, though not the
   * machine losing power. `stateVector` is what that holds. A deletion does not
   * move a state vector, so it is `seq` that says whether an update is safe.
   */
  saved?(seq: number, stateVector: Uint8Array): void
  /**
   * Late words that could not be put anywhere. Each is given to whoever typed it, and to nobody else: if none of their
   * connections is listening, nobody is told.
   */
  unplaced?(items: readonly Unplaced[]): void
  /** The note has been discarded. Nothing more will be heard. */
  gone?(): void
}

/* ── Words that arrive late (T026) ────────────────────────────────────────── */

/**
 * Run after each page update that changed something or names something deleted, in the same turn, so that what it writes
 * reaches the database in the same transaction as the update. Its writes go through the same check as any other and are
 * committed before listeners hear of them. One marked `own` is part of the update's change: it is given to that change's
 * recorder, is shown and undone with it, and gets no record of its own. The others are hidden from history, with the
 * copies they state, so that an undo follows them.
 */
export type AfterUpdate = (arrived: Arrived) => Aftermath | undefined

export interface Aftermath {
  /**
   * In order. Each is its writer's: not always whoever sent the update, as the late one can be the replacement. One that
   * throws or is refused is left out and logged, the rest are made, and what it says `otherwise` is reported with
   * `unplaced`.
   */
  writes: { by: Author; write: (copy: Y.Doc) => Stated; otherwise?: Unplaced[]; own?: true }[]
  unplaced: Unplaced[]
  /** What to add to the record of the update, asked once the writes are in, of the note as it is then. */
  complete?: (note: Y.Doc) => Completion
}

export interface Unplaced {
  by: Author
  /** The block they were typed into, if that is known. */
  block: string | null
  text: string
}

export interface Arrived {
  noteId: string
  /** The note with the update applied. Read only. */
  doc: Y.Doc
  /**
   * The part of the update that was new to the note. Text put into something already removed is only here: the document
   * has dropped it. Its deletions may name what was long gone.
   */
  update: Uint8Array
  /** The units it added. Only these are words that may be moved. */
  added: Span[]
  /** What it took out that its sender had not seen, asked while the words were still there. */
  taken: Taken
  by: Author
  /**
   * What has been done to the note and is still kept, oldest first, the changes still being made included, each with who
   * made it. The last is the change the arrived update is part of, with what that has put in the note and taken out so
   * far: until there is history, that update on its own, and the only one.
   */
  records(): readonly Recorded[]
}

export interface Recorded {
  /** Nobody for the gateway's own mending. */
  by: Author | undefined
  record: ChangeRecord
  /**
   * An undo or a restore, which the history says: what it copied it brought back, and no erasure of the old reaches the
   * copy. The gateway's mending is known by having nobody.
   */
  restores?: true
}

/* ── History (the second pull request) ────────────────────────────────────── */

/**
 * Added to `LiveNote` by the history. `since` is the reader's, from when they were given access: they see no change
 * started and no version kept before it. The owner has none.
 */
export interface LiveHistory {
  /** Newest last. Never a record: a record holds removed text. */
  changes(since?: string): ChangeEntry[]
  /**
   * Waits for a sound tree, 2 seconds at most, and goes ahead either way, leaving a break alone. `may` asks `access.ts`
   * again, after the wait and right before writing. Undefined for a change that is not there for this reader, that cannot
   * be undone, or if `may` says no.
   */
  undo(changeId: string, by: Author, may: () => boolean, since?: string): Promise<Undid | undefined>
  versions(since?: string): VersionEntry[]
  /** As `undo`. Keeps a version first. */
  restore(versionId: string, by: Author, may: () => boolean, since?: string): Promise<Undid | undefined>
  /**
   * Before somebody is given access: ends every change still being typed, keeps a version, and answers with the `since`
   * to store for them, which is later than the start of every change made so far. The caller writes it in the same turn.
   */
  cut(): string
}

export interface ChangeEntry {
  id: string
  by: string
  sessionId: string | null
  startedAt: string
  /** Null while it is still being typed. */
  endedAt: string | null
  kind: "edit" | "undo" | "restore" | "made"
  blocks: string[]
  undoneBy: string | null
}

export interface VersionEntry {
  id: string
  at: string
}

export interface Undid {
  /** The change this made, which can itself be undone. */
  changeId: string
  /** What could not be taken back. */
  left: Left[]
}
