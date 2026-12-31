/**
 * What has been accepted of a note and is not in the database yet, with the words for search that go with it. Each unit
 * is written whole. A helper that ends is given them again with the stored parts.
 */
import type { Database } from "better-sqlite3"
import { isDeepStrictEqual } from "node:util"
import { wordsBehind, writeParts } from "./live-store.js"
import type { SearchText } from "./live-words.js"

export interface Unit {
  made: Uint8Array[]
  /** Who made the newest of it, unless it is all the gateway's own mending. */
  by?: string
  /** The note's number for it. */
  seq: number
  /** What is told once it is committed. */
  committed?: () => void
}

export class Unwritten {
  private units: Unit[] = []
  private words?: { text: SearchText; through: number }
  /** What search was last given. */
  private indexed?: SearchText
  /** The index may lack something of what is stored or waiting. */
  behind: boolean

  constructor(private readonly db: Database, private readonly noteId: string) {
    this.behind = wordsBehind(db, noteId)
  }

  get length(): number {
    return this.units.length
  }

  parts(): Uint8Array[] {
    return this.units.flatMap((unit) => unit.made)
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

  /**
   * Takes the last `count` parts back out of the newest, which is then by `by`, with what waited to be told of them.
   * Answers with whether nothing is left of it, in which case it is gone.
   */
  trim(count: number, by: string): boolean {
    const unit = this.units.at(-1)!
    unit.made = unit.made.slice(0, -count)
    unit.by = by
    unit.committed = undefined
    this.words = undefined
    if (unit.made.length) return false
    this.units.pop()
    return true
  }

  /** The words of the note as it is with everything up to `through`. */
  read(text: SearchText, through: number): void {
    this.words = { text, through }
  }

  private current(seq: number): SearchText | undefined {
    return this.words && this.words.through >= seq ? this.words.text : undefined
  }

  /** Whether there is anything to write, given the note's last number. */
  dirty(seq: number): boolean {
    return this.units.length > 0 || (this.behind && !!this.current(seq))
  }

  /**
   * Writes everything in one transaction, and tells what waited to be told. Answers with how many rows it took, or
   * nothing for a note purged meanwhile. Throws if the database does.
   */
  write(seq: number): number | undefined {
    const units = this.units
    const text = this.current(seq)
    const rows = writeParts(this.db, this.noteId, {
      updates: this.parts(),
      by: [...units].reverse().find((unit) => unit.by !== undefined)?.by,
      search: isDeepStrictEqual(text, this.indexed) ? undefined : text,
      behind: !text,
    })
    if (rows === undefined) return undefined
    this.units = []
    this.behind = !text
    this.indexed = text ?? this.indexed
    for (const unit of units) unit.committed?.()
    return rows
  }

  clear(): void {
    this.units = []
    this.words = undefined
    this.behind = false
  }
}
