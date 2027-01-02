/**
 * What has been accepted of a note and is not in the database yet, with the words for search that go with it. Each unit
 * is written whole. A helper that ends is given them again with the stored parts.
 */
import type { Database } from "better-sqlite3"
import { isDeepStrictEqual } from "node:util"
import type { Kept, Traced } from "./helper-protocol.js"
import type { HistoryWrite } from "./history-store.js"
import { wordsBehind, writeParts } from "./live-store.js"
import type { Retracted } from "./live-reported.js"
import type { Unplaced } from "./live-types.js"
import type { SearchText } from "./live-words.js"

export interface Unit {
  made: Uint8Array[]
  /** Who made the newest of it, unless it is all the gateway's own mending. */
  by?: string
  /** The note's number for it. */
  seq: number
  /** What is told once it is committed. */
  committed?: () => void
  /** What it recorded, written with it. */
  history?: HistoryWrite[]
  unplaced?: Unplaced[]
  /** Reports taken back, wholly or in part. */
  retracted?: Retracted[]
}

/** What goes with an update into the database. */
export type Rows = Pick<Unit, "history" | "unplaced" | "retracted">

/** Who made the newest of these, unless they are all the gateway's own mending. */
const newestWriter = (units: readonly Unit[]): string | undefined => [...units].reverse().find((unit) => unit.by !== undefined)?.by

export class Unwritten {
  private units: Unit[] = []
  /** Read and not written yet: of the note as it is with everything up to `through`. */
  private words?: { text: SearchText; through: number }
  /** What search was last given. */
  private indexed?: SearchText
  /** The index may lack something of what is stored or waiting. */
  behind: boolean

  /** `indexed`: told once what is read off the document has been stored anew. */
  constructor(private readonly db: Database, private readonly noteId: string, private readonly told?: () => void) {
    this.behind = wordsBehind(db, noteId)
  }

  get length(): number {
    return this.units.length
  }

  parts(): Uint8Array[] {
    return this.units.flatMap((unit) => unit.made)
  }

  /** The traces of what is waiting, which a helper is given after those stored. */
  traces(): Traced[] {
    return this.units.flatMap((unit) => unit.history ?? []).flatMap(({ trace, change: { by, kind } }) =>
      trace ? [{ trace, by, ...((kind === "undo" || kind === "restore") && { restores: true as const }) }] : [])
  }

  /** These changes are over, those not written yet too. */
  end(changes: readonly string[], at: string): void {
    for (const write of this.units.flatMap((unit) => unit.history ?? [])) {
      if (changes.includes(write.change.id)) write.endedAt = at
    }
  }

  /** The words of what is stored are to be read again. */
  stale(): void {
    this.words = undefined
    this.indexed = undefined
    this.behind = true
  }

  add(unit: Unit): void {
    this.units.push(unit)
    this.behind = true
  }

  /** Takes the newest back out: what code wrote, which could not be committed. */
  takeBack(): void {
    this.units.pop()
    this.words = undefined
  }

  /** These reports are not to be written with the newest after all. */
  unsay(ids: readonly string[]): void {
    const unit = this.units.at(-1)!
    unit.unplaced = unit.unplaced?.filter(({ id }) => !ids.includes(id!))
  }

  /**
   * Takes the last `count` parts back out of the newest, which is then by `by`, with what waited to be told of them and
   * the records of the writes kept out of the history. `plain` is the record of what stays, without what the parts added
   * to it. Answers with whether nothing is left of it, in which case it is gone.
   */
  trim(count: number, by: string, plain?: Kept | null): boolean {
    const unit = this.units.at(-1)!
    unit.made = unit.made.slice(0, -count)
    unit.by = by
    unit.committed = undefined
    // `plain` null: without what the parts added, the update left nothing to keep.
    unit.history = unit.history?.filter((write) => write.change.kind !== "late" && !(plain === null && write.record && !write.lost))
      .map((write) => (plain && write.record && !write.lost ? { ...write, record: plain.record, trace: plain.trace, size: plain.size } : write))
    this.words = undefined
    if (unit.made.length || unit.history?.length || unit.unplaced?.length || unit.retracted?.length) return false
    this.units.pop()
    return true
  }

  /** The words of the note as it is with everything up to `through`. */
  read(text: SearchText, through: number): void {
    this.words = { text, through }
  }

  /** Whether there is anything to write. */
  dirty(): boolean {
    return this.units.length > 0 || this.words !== undefined
  }

  /**
   * Writes everything in one transaction, and tells what waited to be told. Answers with how many rows it took, or
   * nothing for a note purged meanwhile. Throws if the database does.
   *
   * Words read before the newest change are written all the same, and the note is left marked as behind: waiting for
   * words of the very latest would give search and the list of files nothing for as long as somebody types steadily.
   */
  write(seq: number): number | undefined {
    const units = this.units
    const text = this.words?.text
    const behind = !this.words || this.words.through < seq
    const search = isDeepStrictEqual(text, this.indexed) ? undefined : text
    const rows = writeParts(this.db, this.noteId, {
      updates: this.parts(),
      by: newestWriter(units),
      search,
      behind,
      history: units.flatMap((unit) => unit.history ?? []),
      unplaced: units.flatMap((unit) => unit.unplaced ?? []),
      retracted: units.flatMap((unit) => unit.retracted ?? []),
    })
    if (rows === undefined) return undefined
    this.units = []
    this.words = undefined
    this.behind = behind
    this.indexed = text ?? this.indexed
    for (const unit of units) unit.committed?.()
    if (search) this.told?.()
    return rows
  }

  clear(): void {
    this.units = []
    this.words = undefined
    this.behind = false
  }
}
