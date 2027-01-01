/**
 * What the gateway and the notes helper say to each other (specs/025-notes-canvas: plan.md P4). Every value crosses a
 * process boundary as a structured clone: plain data and bytes, never a function or a shared type.
 *
 * The helper takes messages one at a time in the order they were sent and answers each, so the oldest unanswered one is
 * what it was doing if it ends. Every note the gateway speaks of has been given to it with `load` first.
 */
import type { SearchText } from "./live-words.js"
import type { Author, Refusal, Unplaced } from "./live-types.js"
import type { Break } from "./repair.js"

/**
 * Processor time one message may take, watched from inside the helper. It is there to end something that has run away.
 * It counts the garbage collector's threads too, so honest work spends more of it than the time it holds others up:
 * too tight, it ends that. What stops somebody asking for much again and again is the time each person may take in a
 * minute (`live-guard.ts`).
 */
export const CPU_ALLOWANCE_MS = 8_000
/** What the helper's heap may grow to. */
export const HEAP_LIMIT_MB = 1024

/** Work by name, with its data. */
export interface Named {
  name: string
  data?: unknown
}

export type ToHelper = { note: string } & (
  /** The note's stored parts, oldest first, then what was accepted and is not written yet. */
  | { kind: "load"; parts: Uint8Array[]; words: boolean }
  | { kind: "sync"; stateVector?: Uint8Array }
  | {
    kind: "apply"
    update: Uint8Array
    by: Author
    oneAction: boolean
    /** How many writers this update may add. */
    room: number
    /** The note is near what can be loaded: nothing is taken that adds to it. */
    heavy: boolean
    words: boolean
  }
  | { kind: "save"; by: Author; work: Named; heavy: boolean; words: boolean }
  | { kind: "read"; work: Named }
  | { kind: "repair"; breaks: Break[]; words: boolean }
  /** The whole document, for folding into the database. */
  | { kind: "version" }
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
}

export interface AppliedUpdate extends Seen {
  /** What the document made of the update. */
  made: Uint8Array[]
  /** Words that arrived late, written where they belong. */
  late: Part[]
  unplaced: Unplaced[]
  /** How many writers the update added. */
  writers: number
}

export interface Results {
  load: Seen | { unsound: string }
  sync: Seen & { update: Uint8Array }
  /**
   * `lacks`: what it waits for, as `[writer, how much of theirs]`. `dropped`: what was refused had been applied, so the
   * note is to be loaded again.
   */
  apply: AppliedUpdate | { waits: true; lacks: [number, number][] } | { refused: Refusal; dropped?: boolean }
  save: (Seen & { made: Uint8Array[]; result: unknown }) | { refused: Refusal } | { threw: unknown }
  read: (Seen & { result: unknown }) | { threw: unknown }
  repair: Seen & { made: Uint8Array[] }
  version: Seen & { state?: Uint8Array }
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
