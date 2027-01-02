/**
 * The interface of a human note's live document (specs/025-notes-canvas: FR-007, 008, 012, 014, 017, 021, plan.md P4
 * and P5). The live connection, the routes, the agents' tools and the forwarding of late words are built on it.
 *
 * Nothing here decides who may reach a note. `access.ts` does, and a caller asks it first, every time. The document is
 * open in a process of its own, so whatever touches it takes a moment, and access can be taken away meanwhile: each call
 * that answers with something of the note, or changes it, is given `may`, which asks `access.ts` again and is asked
 * after the helper has answered, right before anything is handed on or written.
 */
import type { CopyRequest } from "./helper-compose.js"
import type { Composing } from "./live-compose.js"
import type * as Y from "yjs"
import type { Span, ChangeRecord, Left } from "./change-types.js"
import type { DrawnVersion, NamedRead, NamedWrite } from "./helper-works.js"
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
  /** The note an agents' note would make, built in the helper and stored nowhere. It counts against `by`. */
  compose(by: Author, request: CopyRequest): ReturnType<Composing>
  /**
   * The note's one live document, loaded when something is first asked of it. It stays loaded until everybody who opened
   * it has released it and a quiet minute has passed. Throws for a note with no row and for a purged one.
   */
  open(noteId: string): LiveNote
  /** A purged note: dropped from memory, and nothing of it is written again. */
  discard(noteId: string): void
  /**
   * Writes what is waiting, at once, then folds, lets every note go and stops the helper. A busy helper is given a moment
   * and then ended: what it had not answered is refused as busy. For shutdown.
   */
  close(): Promise<void>
}

export interface LiveNote extends LiveHistory {
  readonly id: string

  /* ── A page ─────────────────────────────────────────────────────────────── */

  /** What the note has of each writer. */
  stateVector(by: Author): Promise<{ stateVector: Uint8Array } | { refused: Refusal }>
  /**
   * What a page with this state vector lacks, or all of it: the document, which holds no deleted text. Never the log.
   * Listen before asking, so that nothing that happens meanwhile is missed.
   */
  diff(by: Author, may: () => boolean, stateVector?: Uint8Array):
    Promise<{ update: Uint8Array; stateVector: Uint8Array } | { refused: Refusal }>
  /**
   * Told of every change from now on. `by` says whose connection this is, if it is a person's: late words of theirs that
   * could not be placed are told to it, and when their last one goes, their change ends. Answers with what takes the
   * listener off again, which also drops what is waiting from it.
   */
  listen(listener: Listener, by?: Author): () => void
  /** A page's update. Updates are taken in the order they are given. */
  apply(update: Uint8Array, by: Author, how?: Arrival): Promise<Applied>

  /* ── Code ───────────────────────────────────────────────────────────────── */

  /**
   * Waits for a sound tree, 2 seconds at most, and gives `work` a copy of the note, mended if it is still broken then.
   * Writing to the copy does nothing. Rejects with what `work` threw.
   */
  read<T>(by: Author, work: NamedRead<T>, may: () => boolean): Promise<{ result: T } | { refused: Refusal }>
  /**
   * A change by code, such as an agent's save. Waits as `read` does, and is turned away as `busy` if the tree is still
   * broken then. Otherwise runs `work` on a copy, so that what it reads is what it changes. What it writes is checked
   * like a page's update, is one change, and is committed before any listener hears of it. It may answer with the copies
   * of text it made, for undo. If it throws, nothing has changed, and the call rejects with what it threw: as a plain
   * `Error` with its message, since a class of its own, its name and its fields do not come back from the helper. Work
   * that has more to say, such as that two saves met, answers it as its result.
   */
  write<T>(by: Author, work: NamedWrite<T>, may: () => boolean, kind?: WriteKind): Promise<Applied & { result?: T }>

  /* ── Its files ──────────────────────────────────────────────────────────── */

  /**
   * Stores which files the note has, of everything accepted so far, and answers once that is stored. The list follows
   * the words for search, so it can be a moment behind the note (files.ts): whatever is about to give somebody access to
   * a note asks this first, and gives it only on `recorded`. Those who have access already are served what the list has.
   */
  recordFiles(by: Author): Promise<{ recorded: true } | { refused: Refusal }>

  /**
   * Once everything asked of the note before this is done, writes what has been accepted without waiting for the quarter
   * second, so that its listeners are told `saved`. For a connection that is about to be closed.
   */
  settled(): Promise<void>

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
  /** It is what a page had on connecting: what it kept while away, and its answer to the gateway's sync. */
  returning?: boolean
  /**
   * The listener of the connection it came on. Handed back with the change, so that a connection is not sent its own,
   * and what waits from a connection is dropped when its listener goes.
   */
  from?: Listener
  /**
   * Asked after the helper has applied the update and right before it is stored or told, and before an update that waited
   * is applied. False refuses it as `denied`.
   */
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
 *   page's update of more than 4 MB. Or it is more than the helper has for one thing: an update, a save, an undo or a
 *   restore that ended it by itself is refused for good as this.
 * - `worn`: it is from a new writer, and the note has had the 20,000 it may have. Making it smaller does not help: what
 *   helps is a copy of it (`copyContent`), which starts afresh. It can still be read and restored, and code and the pages
 *   that have written to it already still write.
 * - `unreadable`: not an update, or one past what an update or a note may be made of (`live-bounds.ts`).
 * - `gone`: the note was discarded, or let go at shutdown.
 * - `busy`: the database or the helper failed, or, for code's write, the tree is broken. Nothing is lost: try again
 *   shortly. A page keeps its document, and what the note lacks of it is sent when it connects again.
 * - `denied`: `may` said no.
 * - `spent`: what this person, or this note, has asked of the helper is past what one may in a minute. For a while
 *   nothing is taken or given. Or this person has asked too much of it over the last ten minutes, or their changes have
 *   kept ending it: for a while they may change nothing, though they can still read. A page keeps its unsent words.
 * - `closed`: the note cannot be opened within the helper's limits. Its saved words can still be read by search, and an
 *   earlier version restored.
 */
export type Refusal = "id" | "large" | "oversize" | "worn" | "unreadable" | "gone" | "busy" | "denied" | "spent" | "closed"

export interface Placed {
  id: string
  text: string
}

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
  /**
   * Words told in `unplaced` that are now in the note, wholly or in part: what is still not, by the id they were told
   * under, and "" where that is nothing. To their typist, and to nobody else.
   */
  placed?(items: readonly Placed[]): void
  /** Every name their words may be stored under, where `placed` is to go by more than the one they listen as. */
  names?(): readonly string[]
  /** The note has been discarded. Nothing more will be heard. */
  gone?(): void
  /** An agent's save has changed the note and is committed, for a page to show that it was here and in which blocks. */
  agentSaved?(agent: string | null, blocks?: readonly string[]): void
  /**
   * The person of this connection, or the note, is past what it may ask of the helper, or the note is closed. Nothing
   * more is taken from this connection, which is to be closed.
   */
  stopped?(why: "spent" | "closed"): void
}

/* ── Words that arrive late (T026) ────────────────────────────────────────── */

/**
 * Run in the helper after each page update that changed something or names something deleted, so that what it writes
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
   * `unplaced`. What it says `then` is reported only if the write is in the note.
   */
  writes: { by: Author; write: (copy: Y.Doc) => Stated; otherwise?: Unplaced[]; then?: Unplaced[]; own?: true }[]
  unplaced: Unplaced[]
  /** What to add to the record of the update, asked once the writes are in, of the note as it is then. */
  complete?: (note: Y.Doc) => Completion
  /** Which of these characters, reported earlier as put nowhere, can be seen in it by then. */
  found?: (watch: readonly Watched[]) => Span[]
}

/** Characters reported as put nowhere. */
export interface Watched {
  units: Span[]
  /** What they are, in that order: said only to whoever sends the update at hand, of what was reported to them. */
  text?: string
}

export interface Unplaced {
  /** What to dismiss it by, once it is stored. */
  id?: string
  by: Author
  /** The block they were typed into, if that is known. */
  block: string | null
  text: string
  /** Nothing says who typed them: they are `by` whoever sent the update. */
  unknownTypist?: true
  /** The ids of the characters of `text`, in its order, by which the typist's own removal of them is known. */
  units?: Span[]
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
  /** The update as the page sent it, with what the note had of it already. */
  sent: Uint8Array
  /** The units it added. Only these are words that may be moved. */
  added: Span[]
  /** What it took out that its sender had not seen, asked while the words were still there. */
  taken: Taken
  by: Author
  /** What has been reported so far. */
  watch?: readonly Watched[]
  /** The update holds what one thing a person did made, and nothing else. */
  oneAction?: boolean
  /** It is what a page had on connecting (`Arrival`). */
  returning?: boolean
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

/* ── History ──────────────────────────────────────────────────────────────── */

/**
 * The history of a note (FR-008, 017). `since` is the reader's, from when they were given access: they see no change
 * started and no version kept before it, and one asked for by its id is answered as one that does not exist. It is always
 * given: `historyFrom` (`access.ts`) says what it is, `FROM_THE_START` for the owner.
 * `may` asks `access.ts` again, after whatever was waited for and before anything is stored or handed out.
 */
export interface LiveHistory {
  /** The changes, the oldest first; a change still being typed too. Never a record, which holds removed text. */
  changes(may: () => boolean, since: string): ChangeEntry[] | undefined
  /**
   * Takes one change back, itself a change that can be taken back. Waits for a sound tree, 2 seconds at most, and goes
   * ahead either way, leaving a break alone. Undefined for a change that is not there for this reader or cannot be
   * undone. Refused as `NotUndone`, the note is untouched and a version is the way back.
   */
  undo(changeId: string, by: Author, may: () => boolean, since: string):
    Promise<Undid | { refused: Refusal } | NotUndone | undefined>
  versions(may: () => boolean, since: string): VersionEntry[] | undefined
  /**
   * One version drawn as text, with nothing of the note changed. Undefined for one that is not there for this reader,
   * asked again with `may` once it is drawn.
   */
  look(versionId: string, by: Author, may: () => boolean, since: string): Promise<SeenVersion | undefined>
  /**
   * Makes the note hold what the version held, as one change. Keeps a version first. Never refused for size. A note that
   * cannot be opened has the version put in place of what is stored: there is then nothing to undo, and `document` goes up.
   */
  restore(versionId: string, by: Author, may: () => boolean, since: string):
    Promise<Undid | { refused: Refusal } | undefined>
  /**
   * Before somebody is given access, by `by`: ends every change still being typed, takes out formatting that marks
   * nothing, keeps a version, and calls `give` with the `since` to store for them, which is later than the start of every
   * change made so far. All in one turn of the note, so nothing comes between: `give` stores it before it returns.
   * `busy`, `spent` or `closed`: `give` was not called, and nobody is to be given access. `closed` is a note that cannot
   * be opened: it opens again by itself after a while, and restoring a version opens it at once.
   */
  cut(by: Author, give: (since: string) => void): Promise<{ since: string } | { refused: Refusal }>
  /**
   * Late words of this author's that could not be put anywhere, until they dismiss them. What nothing says they typed is
   * there from their `since` on only: to them it is an id that names nothing otherwise.
   */
  unplaced(by: Author, may: () => boolean, since: string): Returned[] | undefined
  dismiss(id: string, by: Author, may: () => boolean, since: string): boolean
  /**
   * Goes up when a version is restored over a note that could not be opened. A page that has an older document cannot be
   * merged with this one: it reloads before it writes.
   */
  readonly document: number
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
  /**
   * Those of `blocks` that are no line of the note's, as each was when the change was made: the canvas, a card, what
   * stands straight on the canvas, an empty line that came or went with a card. Absent for a change recorded before.
   */
  things?: string[]
  /** The undo that has taken this change back, null while the change is in effect, as after that undo is itself undone. */
  undoneBy: string | null
  /** False where no record of it could be made, or this gateway cannot read the one there is. */
  undoable: boolean
  /** Where no record of it could be made: the version that holds the note as it was before what is missing. */
  version: string | null
  /** An edit that put nothing in and set nothing: all it did was take out. */
  removedOnly?: true
}

/**
 * An undo that cannot be done, with the version that is the way back instead, null where there is none for this reader.
 * `unrecorded`: it needs a record there is none of, and the version is the one kept before what is missing. `large`: it
 * is more than can be taken back at once, and the version is the newest from before the change.
 */
export interface NotUndone {
  refused: "unrecorded" | "large"
  version: string | null
}

export interface VersionEntry {
  id: string
  at: string
}

/**
 * A version as it is looked at. With no `markdown`, `problem` says why: restoring it may work all the same.
 */
export type SeenVersion = VersionEntry & (DrawnVersion | { markdown: null; problem: "unreadable" | "busy" | "spent" })

export interface Returned {
  id: string
  /** The block they were typed into, if that is known. */
  block: string | null
  text: string
  at: string
}

export interface Undid {
  /** The change this made, which can itself be undone. Null where nothing was left to take back, and none was made. */
  changeId: string | null
  /** What could not be taken back. */
  left: Left[]
  /** False where others' formatting or places may not be as they were before the change. */
  exact: boolean
}
