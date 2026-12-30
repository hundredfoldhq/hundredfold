/** What a change record holds. It is plain JSON, so it can be stored and read back. The rules are in `changes.ts`. */

/** One character, list entry or embed in a Yjs sequence. Its id never changes, and is never used again. */
export type UnitId = [client: number, clock: number]

export type Attributes = Record<string, unknown>

/** A value as it was, with the ids of everything in its sequences. */
export type Snap =
  | { kind: "json"; value?: unknown }
  | { kind: "text"; runs: Run[] }
  | { kind: "list"; runs: Run[] }
  | { kind: "map"; entries: [string, Snap][] }

/** Units with consecutive ids: a string is characters, an array is list entries or embeds. */
export type Run = [client: number, clock: number, items: string | Snap[], attributes?: Attributes]

export type Span = [client: number, clock: number, length: number]

/** The same content under new ids: split, join, a change of kind and a restore all copy. */
export type Copy = [client: number, clock: number, toClient: number, toClock: number, length: number]

/** Where a sequence or a map is: a block's id, then map keys and list entries. */
export type Path = [string, ...(string | UnitId)[]]

/** Where a block stood among its siblings. `prev` and `next` are nearest first. */
export interface Place {
  parent: string
  ref: UnitId
  index: number
  prev: string[]
  next: string[]
}

export interface Ref {
  parent: string
  ref: UnitId
}

export interface Move {
  id: string
  from?: Place
  /** The parents above `from.parent`, nearest first. */
  up?: string[]
  to?: Ref
}

export interface Removed {
  id: string
  snap: Snap
  place?: Place
  /** The parents above `place.parent`, nearest first. */
  up: string[]
}

export interface Added {
  id: string
  snap: Snap
  place?: Place
}

export interface ValueChange {
  path: Path
  key: string
  before?: Snap
  after?: Snap
}

/** Units taken out of one sequence, and what stood either side of them. */
export interface Cut {
  path: Path
  kind: "text" | "list"
  runs: Run[]
  left?: UnitId
  right?: UnitId
}

/** One formatting key set on characters that stayed. `null` is "not set". */
export interface Mark {
  spans: Span[]
  key: string
  before: unknown
  after: unknown
}

/** What one transaction did. */
export interface Step {
  /**
   * Its copies are all in it or known: it was marked as one action, or written by code that states what it
   * copied. Without that a copy of what it took out can be anywhere in the change.
   */
  oneAction: boolean
  removed: Removed[]
  added: Added[]
  moves: Move[]
  values: ValueChange[]
  cuts: Cut[]
  puts: Span[]
  /** List entries that are themselves maps or text, as they were put in. */
  elements: [client: number, clock: number, snap: Snap][]
  marks: Mark[]
}

/**
 * Where an undo did not leave things as they were before the change. `kept`: something the change put in is still
 * there. `gone`: something it took out could not be brought back. `moved`: a block is not where it was.
 * `setting`: a setting, kind or formatting somebody has changed since. `back`: what came back may include text
 * somebody has since deleted from a copy the change made of it.
 */
export interface Left {
  block: string
  what: "kept" | "gone" | "moved" | "setting" | "back"
}

export interface ChangeRecord {
  version: 1
  steps: Step[]
  copies: Copy[]
  /** Blocks whose kind was changed by putting a new block in their place: old id, new id. */
  replaced: [string, string][]
  /**
   * Text the change took out of a `Y.Text` and ended by putting back into it, as a split and a join do:
   * it did not move. `ids` are what it is called now, `was` what it was called on the way.
   */
  returned: { ids: Span[]; was: Span[] }
}
