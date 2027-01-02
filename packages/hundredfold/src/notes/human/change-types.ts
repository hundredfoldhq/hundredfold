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
 * there, or what came back may not be where it stood. `gone`: something it took out could not be brought back.
 * `moved`: a block is not where it was. `setting`: a setting, kind or formatting somebody has changed since.
 * `back`: what came back may include text somebody has since deleted from a copy the change made of it.
 */
export interface Left {
  block: string
  what: "kept" | "gone" | "moved" | "setting" | "back"
}

/**
 * A value as a change found it, to be put back. Like `Snap`, but a run may say only how many units it has, where
 * the note or the record's own steps still hold them, and a map lists only what the change altered, with `null`
 * for a key that was not there.
 */
export type Prior =
  | { kind: "json"; value?: unknown }
  | { kind: "text" | "list"; runs: PriorRun[] }
  | { kind: "map"; entries: [string, Prior | null][] }

export type PriorRun = [client: number, clock: number, items: number | string | Snap[], attributes?: Attributes]

/** Units with consecutive ids and the same formatting, without what they hold. */
export type IdRun = [client: number, clock: number, length: number, attributes?: Attributes]

/**
 * What a change left in a block, children apart: its texts and lists by the ids and formatting of what is in
 * them, and everything else as one hash.
 */
export interface Print {
  rest: string
  sequences: [path: string[], runs: IdRun[]][]
  /**
   * The keys that led to each thing the change altered: a text, a table cell, a shape's setting. Only those are
   * in the print. Absent for a block the change made, all of which is.
   */
  parts?: string[][]
}

/** A block whose content the change altered. */
export interface Altered {
  id: string
  /** Absent for a block the change made. */
  was?: Extract<Prior, { kind: "map" }>
  /** Absent for a block the change removed. */
  now?: Print
}

/** A child the change took out of a list, with the reference it had and what stood nearest either side. */
export interface Unlisted {
  child: string
  ref: UnitId
  /**
   * The reference that stands where it did, if one does: the block listed again, or the one that took its place
   * in a change of kind, in the same order as everything else that stayed or stands.
   */
  at?: UnitId
  prev: string[]
  next: string[]
}

/** What the change did to one block's list of children. */
export interface Listing {
  parent: string
  made: [child: string, client: number, clock: number][]
  gone: Unlisted[]
}

/** What it takes to put back exactly what was there, while nobody else has touched what the change altered. */
export interface Before {
  blocks: Altered[]
  lists: Listing[]
}

/**
 * The order of the ids in a text that is no longer in the note, the erased ones too, and no content: what was
 * typed in it and arrives late is placed by it. With `after` or `before`, ids typed between
 * those two, in a text recorded earlier.
 */
export interface GoneText {
  block: string
  /** The keys that led from the block to the text. */
  path: string[]
  /** The id of the text itself, which is all an insert into an empty text names. */
  text: UnitId
  order: Span[]
  /** Those of them that had been erased before the text went: where each stretch starts in `order`, and its length. */
  erased?: [at: number, length: number][]
  /** Those of them that are format marks and no characters, in the same way. */
  marks?: [at: number, length: number][]
  /**
   * What each stretch was typed between, null for an end of the text, where that is not the one before it in `order` and
   * the one after its ids in a row. By it others typed at the same spot are put in the order every page has them in.
   */
  typed?: [at: number, length: number, origin: UnitId | null, right: UnitId | null][]
  after?: UnitId
  before?: UnitId
  /** Ids typed there while the text was empty, in the same way: they name no other. */
  alone?: true
}

/**
 * Second copies the gateway took out in one write: from each character that went to the one that stays, and when. An
 * erasure of the one that stays, by somebody who may have seen both, is offered to its typist (`forward.ts`).
 */
export interface Twins {
  at: number
  pairs: Copy[]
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
  /** Absent where somebody else has written in what the change altered, and for a repair. */
  before?: Before
  gone?: GoneText[]
  /**
   * Copies another write made, after the change, of words the change took out without having seen them. They are not
   * the change's own words: an undo brings the originals back and takes the copies out, and where a copy has been
   * taken out already it leaves the original out too.
   */
  carried?: Copy[]
  /**
   * Known only once the change was in, and read only by what places late words. `moved`: what each action of it took out
   * and wrote again, where its own record has no copy, one list for each. `same`: what it wrote or took out
   * and was not written again, because the note had the character under that other id.
   */
  moved?: Copy[][]
  same?: Copy[]
  /** The characters the gateway wrote for late words that came with the change, whoever's they are. */
  forwarded?: Span[]
  /** What the gateway took a second copy of out, as part of the change. */
  twins?: Twins[]
  /** Its copies were all said by the code that wrote, as an undo's are, not read off the text. */
  stated?: true
}
