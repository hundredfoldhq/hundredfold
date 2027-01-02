/**
 * What the gateway and the notes helper say to each other (specs/025-notes-canvas: plan.md P4). Every value crosses a
 * process boundary as a structured clone: plain data and bytes, never a function or a shared type.
 *
 * The helper takes messages one at a time in the order they were sent and answers each, so the oldest unanswered one is
 * what it was doing if it ends. Every note the gateway speaks of has been given to it with `load` first.
 */
import type { Left, Span } from "./change-types.js"
import type { ComposeResult, CopyRequest } from "./helper-compose.js"
import type { DrawnVersion } from "./helper-works.js"
import type { SearchText } from "./live-words.js"
import type { Author, Refusal, Unplaced, Watched } from "./live-types.js"
import type { Break } from "./repair.js"

/**
 * Processor time one message may take, watched from inside the helper. It is there to end work that never stops, not to
 * judge large work, which the limits on what is recorded and undone do: so it is long enough for the largest of that on
 * a slower machine and on Node 22. It counts the garbage collector's threads too, so honest work spends more of it than
 * the time it holds others up. What stops somebody asking for much again and again is the time each person may take in a
 * minute (`live-guard.ts`).
 */
export const CPU_ALLOWANCE_MS = 20_000
/** What the helper says as it ends itself for that, which tells its end from a kill by anything else. */
export const OUT_OF_TIME = "The notes helper is out of processor time"
/** What the helper's heap may grow to. */
export const HEAP_LIMIT_MB = 1024

/** A record and its trace, packed (`record-codec.ts`). */
export interface Kept {
  record: Uint8Array
  trace: Uint8Array
  /** The record's bytes unpacked. */
  size: number
  blocks: string[]
  /** It holds something to list and undo. */
  shown: boolean
  /** What it did: record-codec.ts, `PUT_IN` and `TAKEN_OUT`. */
  effect: number
  /** Those of `blocks` that are no line of the note's (change-things.ts). Absent where nothing told them apart. */
  things?: string[]
  /** The lines among them that have words, which are none of `things`, whatever an earlier part said. */
  written?: string[]
}

/** What late words read of one change that is over. */
export interface Traced {
  trace: Uint8Array
  /** Nobody for the gateway's own mending. */
  by: Author | undefined
  /** An undo or a restore. */
  restores?: true
}

/** Work by name, with its data. */
export interface Named {
  name: string
  data?: unknown
}

export type ToHelper = { note: string } & (
  /**
   * The note's stored parts, oldest first, then what was accepted and is not written yet; and the traces of the changes
   * kept, oldest first.
   */
  | { kind: "load"; parts: Uint8Array[]; traces: Traced[]; words: boolean }
  | { kind: "sync"; stateVector?: Uint8Array }
  /** A kept version with the marks that mark nothing taken out, to be stored. Needs no note loaded. */
  | { kind: "clean"; state: Uint8Array; parts?: number[] }
  /** The note an agents' note would make, to be looked at or stored. Needs no note loaded, and changes none. */
  | { kind: "compose"; request: CopyRequest }
  /** A kept version drawn as text, to be looked at. Needs no note loaded, and changes none. */
  | { kind: "draw"; state: Uint8Array; parts?: number[] }
  | {
    kind: "apply"
    update: Uint8Array
    by: Author
    /** The change still being typed that it is part of. */
    change: string
    oneAction: boolean
    returning?: boolean
    /**
     * Characters reported as put nowhere: asked are which of them this update names as deleted, and which the note has
     * by now under another id.
     */
    watch?: Watched[]
    /** How many writers this update may add. */
    room: number
    /** The note is near what can be loaded: nothing is taken that adds to it. */
    heavy: boolean
    words: boolean
  }
  | { kind: "save"; by: Author; work: Named; heavy: boolean; words: boolean }
  | { kind: "read"; work: Named }
  | { kind: "repair"; breaks: Break[]; words: boolean }
  /** These changes are over: the record of each, of all of it. */
  | { kind: "close"; changes: string[] }
  /**
   * Takes a change back: its records, the newest first, and every other record made since the first of them, the oldest
   * first. `earlier` is the traces of those made before.
   */
  | { kind: "undo"; by: Author; target: Uint8Array[]; later: Uint8Array[]; earlier: Uint8Array[]; watch?: Watched[]; words: boolean }
  /** Makes the note hold what a kept version held. */
  | { kind: "restore"; by: Author; state: Uint8Array; parts?: number[]; watch?: Watched[]; words: boolean }
  /** Takes out formatting that marks nothing. */
  | { kind: "tidy" }
  /**
   * The whole document, for folding into the database. `keep`: compressed, to be kept as a version. `mend`: of a copy
   * with its tree mended, if it is broken.
   */
  | { kind: "version"; keep?: boolean; mend?: boolean }
  | { kind: "words" }
  | { kind: "drop" }
)

export type Kind = ToHelper["kind"]

/** How the document stands after a message. */
export interface Seen {
  stateVector: Uint8Array
  /** What is broken in the block tree. */
  breaks: Break[]
  /** Bytes of the document as it would be stored: no less than the truth. */
  size: number
  words?: SearchText
}

/** Bytes one writer's part of the document changed by, told and stored as one. */
export interface Part {
  by: Author | undefined
  made: Uint8Array[]
  /** What is reported in its place if it cannot be committed. */
  otherwise?: Unplaced[]
  /** What is reported once it is committed. */
  then?: Unplaced[]
  /** Its record, if it is kept out of the history and has one of its own. */
  history?: Kept
}

export interface AppliedUpdate extends Seen {
  /** What the document made of the update. */
  made: Uint8Array[]
  /** Words that arrived late, written where they belong. */
  late: Part[]
  unplaced: Unplaced[]
  /** Those of `watch` that the sender has removed by this one thing they did. */
  removed?: Span[]
  /** Those of `watch` that can be seen in the note again. */
  found?: Span[]
  /** How many writers the update added. */
  writers: number
  /** What this update did, for the change it is part of. `UNRECORDED` where no record of it could be made. */
  history?: Kept
  /** As `history`, without what was found out about late words: kept instead if their writes cannot be committed. */
  plain?: Kept | null
}

export interface Results {
  load: Seen | { unsound: string }
  sync: Seen & { update: Uint8Array }
  /**
   * `lacks`: what it waits for, as `[writer, how much of theirs]`. `dropped`: what was refused had been applied, so the
   * note is to be loaded again.
   */
  apply: AppliedUpdate | { waits: true; lacks: [number, number][] } | { refused: Refusal; dropped?: boolean }
  save: (Seen & { made: Uint8Array[]; result: unknown; history?: Kept }) | { refused: Refusal } | { threw: unknown }
  read: (Seen & { result: unknown }) | { threw: unknown }
  repair: Seen & { made: Uint8Array[]; history?: Kept }
  /** By the id of each change that could be read. */
  close: { records: [string, Kept][] }
  /** `words`: what the version says, unless that could not be read. */
  clean: { state: Uint8Array; words?: SearchText }
  /**
   * `history`: what the undo did, a record for each it took back. `unreadable`: a record of the change could not be;
   * `gap`: one made since could not.
   */
  undo: (Seen & { made: Uint8Array[]; history: Kept[]; found?: Span[]; left: Left[]; exact: boolean }) | { refused: Refusal } | { gap: true }
  restore: (Seen & { made: Uint8Array[]; history?: Kept; found?: Span[] }) | { refused: Refusal }
  compose: ComposeResult
  /** `unreadable`: it cannot be drawn. */
  draw: DrawnVersion | { unreadable: true }
  tidy: Seen & { made: Uint8Array[] }
  /** `files`: the sources of the files it holds, where it is to be kept. */
  version: Seen & { state?: Uint8Array; files?: string[] }
  words: Seen
  drop: object
}

export interface Measured {
  /** Milliseconds of processor the message took. */
  ms: number
  /** Bytes of heap in use after it. */
  heap: number
}

/** One for each message, in order. `failed` is a fault of the helper's own, after which it no longer holds the note. */
export type Answer<K extends Kind = Kind> = Measured & { id: number } & ({ result: Results[K] } | { failed: string })

/** `ready` comes once, before anything is taken. */
export type FromHelper = Answer | { log: string } | { ready: true }
