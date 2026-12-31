/**
 * The interface of a human note's live document (specs/025-notes-canvas: FR-007, 008, 012, 014, 017, 021, plan.md P4
 * and P5). The live connection, the routes, the agents' tools and the forwarding of late words are built on it.
 *
 * Nothing here decides who may reach a note. `access.ts` does, and a caller asks it first, every time.
 */
import type * as Y from "yjs"
import type { Span, ChangeRecord, Left } from "./change-types.js"
import type { Stated } from "./change-record.js"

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
   * it and a quiet minute has passed. Throws for a note with no row, and for a purged one.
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

  stateVector(): Uint8Array
  /** What a page with this state vector lacks, or all of it: the document, which holds no deleted text. Never the log. */
  diff(stateVector?: Uint8Array): Uint8Array
  /**
   * Told of every change from now on. `by` says whose connection this is, if it is a person's: when their last one goes,
   * their change ends. Answers with what takes the listener off again.
   */
  listen(listener: Listener, by?: Author): () => void
  /** A page's update. */
  apply(update: Uint8Array, by: Author, how?: Arrival): Applied

  /* ── Code ───────────────────────────────────────────────────────────────── */

  /** Waits for a sound tree, 2 seconds at most, and gives `work` a copy of the note. Writing to the copy does nothing. */
  read<T>(work: (copy: Y.Doc) => T): Promise<T>
  /**
   * A change by code, such as an agent's save. Waits as `read` does, then runs `work` on a copy, at once, so that what it
   * reads is what it changes. What it writes is checked like a page's update and is one change. It may answer with the
   * copies of text it made, for undo. If it throws, nothing has changed.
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
  /** Handed back to the listeners with the change, so that a connection is not sent its own. */
  from?: unknown
  /**
   * For an update that had to wait: called once, when it is applied or refused. Not called if the note is let go first,
   * or if so many are waiting that the oldest is dropped. The page still holds it as unconfirmed either way.
   */
  applied?: (result: { seq: number } | { refused: Refusal }) => void
}

export type Applied =
  /** Applied. It is on disk once a listener is told `saved` with this number or a later one. */
  | { seq: number }
  /**
   * It needs something the note does not have yet. It is not in the document, is not stored and is sent to nobody. It is
   * applied by itself, with its own mark, when what it needs arrives. Listeners then hear of it as of any other.
   */
  | { waiting: true }
  | { refused: Refusal }

/**
 * `id`: a block or canvas element with an id outside letters, digits, `-` and `_`, or a shape the document may not have.
 * `large`: it takes the note's text past 2 MB. `unreadable`: not an update. Nothing of a refused update is kept.
 */
export type Refusal = "id" | "large" | "unreadable"

export interface Listener {
  /** A change to the document, at once: a page's update, code's, a repair's, an undo's, forwarded words. */
  changed?(update: Uint8Array, from: unknown, seq: number): void
  /**
   * Everything applied up to `seq` is committed to the database. `stateVector` is what that holds. A deletion does not
   * move a state vector, so it is `seq` that says whether an update is safe.
   */
  saved?(seq: number, stateVector: Uint8Array): void
}

/* ── Words that arrive late (T026) ────────────────────────────────────────── */

/**
 * Run after each page update is applied, in the same turn, so that what it writes reaches the disk in the same
 * transaction as the update. It answers with what else to write, or nothing. That goes through the same check as any
 * write, and is recorded as the writer's, hidden from history, with the copies it states, so that an undo follows them.
 */
export type AfterUpdate = (arrived: Arrived) => ((copy: Y.Doc) => Stated) | undefined

export interface Arrived {
  noteId: string
  /** The note with the update applied. Read only. */
  doc: Y.Doc
  /** The update as it came. Text put into something already removed is only here: the document has dropped it. */
  update: Uint8Array
  /** The units it added that the document did not have. */
  added: Span[]
  by: Author
  /** What has been done to the note and is still kept, oldest first, the changes still being made included. */
  records(): readonly ChangeRecord[]
}

/* ── History (the second pull request) ────────────────────────────────────── */

/**
 * Added to `LiveNote` by the history. `since` is the reader's, from when they were given access: they see no change
 * started and no version kept before it. The owner has none.
 */
export interface LiveHistory {
  /** Newest last. Never a record: a record holds removed text. */
  changes(since?: string): ChangeEntry[]
  /** Waits for a sound tree. Undefined for a change that is not there for this reader, or cannot be undone. */
  undo(changeId: string, by: Author, since?: string): Promise<Undid | undefined>
  versions(since?: string): VersionEntry[]
  /** Keeps a version first. Undefined for a version that is not there for this reader. */
  restore(versionId: string, by: Author, since?: string): Promise<Undid | undefined>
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
