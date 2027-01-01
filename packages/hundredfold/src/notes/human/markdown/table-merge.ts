/**
 * A table's change: rows and columns are matched as blocks are, then cells are merged one at a time. What somebody
 * has typed in keeps its row and column.
 */
import { align, RewrittenTooMuch, type Item } from "./align.js"
import { newId, textFrom } from "./build.js"
import { keyBetween } from "./order-keys.js"
import { cellKey, standsBefore, tableShape, type TableShape, textOf, type YBlock } from "./note.js"
import type { NoteRead } from "./read.js"
import { addWords, mergeText, target, writtenSince } from "./text-merge.js"
import { type Delta, plain, sameMarks } from "./types.js"

export interface TableChange {
  block: YBlock
  before: Delta[][]
  after: Delta[][]
  /** The rows and columns in the order they were read. */
  shape: TableShape
  read: NoteRead
  id: string
}

const items = (lines: Delta[][]): Item[] =>
  lines.map((cells) => {
    const words = cells.map(plain)
    return { key: JSON.stringify(words), family: "row", kind: "row", words: words.join(" "), under: "" }
  })

const column = (rows: Delta[][], c: number): Delta[] => rows.map((row) => row[c] ?? [])
const columnsOf = (rows: Delta[][]): Delta[][] => (rows[0] ?? []).map((_, c) => column(rows, c))

interface Side {
  part: "rows" | "columns"
  /** The ids read, in order, and for each new line the id it is, or a new one. */
  old: string[]
  ids: string[]
  /** The new lines that are old ones put somewhere else. */
  moved: Set<number>
}

/** Which new line is which old one. A line that has no old one gets a new id. */
function lines(part: Side["part"], old: string[], before: Delta[][], after: Delta[][]): Side {
  const { pairs, moved, guessed } = align(items(before), items(after))
  if (guessed) throw new RewrittenTooMuch()
  return { part, old, moved, ids: after.map((_, i) => (pairs.has(i) ? old[pairs.get(i)!] : newId())) }
}

/** Where each id stands in a list, to be looked up without going through it. */
const places = (ids: string[]): Map<string, number> => new Map(ids.map((id, i) => [id, i]))

const orderKey = (part: string, id: string): string => `prop:${part}.${id}.order`

/** Where `id` stands, or would, among lines that are in order. */
function spot(held: string[], id: string, orderOf: (id: string) => string): number {
  const key = orderOf(id)
  let [low, high] = [0, held.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if (standsBefore(orderOf(held[middle]), held[middle], key, id)) low = middle + 1
    else high = middle
  }
  return low
}

/** The nearest line written before line `i` that the table has. */
function lineBefore(ids: string[], i: number, there: Set<string>): string | undefined {
  let at = i - 1
  while (at >= 0 && !there.has(ids[at])) at--
  return ids[at]
}

/**
 * Puts the new, the moved and the returning lines where they were written, between the lines that are still there.
 * The table's order is read once and kept as lines go in: reading it again for each would be slow.
 */
function arrange(block: YBlock, { part, old, ids, moved }: Side, back: Set<string>): void {
  const read = new Set(old)
  const held = tableShape(block)[part]
  const there = new Set(held)
  const orderOf = (id: string): string => String(block.get(orderKey(part, id)))
  const order = (index: number): string | null => (held[index] ? orderOf(held[index]) : null)
  ids.forEach((id, i) => {
    if (read.has(id) && !moved.has(i) && !back.has(id)) return
    // One that somebody has taken out since stays out, unless the writer wrote in it.
    if (moved.has(i) && !there.has(id) && !back.has(id)) return
    if (there.delete(id)) held.splice(spot(held, id, orderOf), 1)
    const before = lineBefore(ids, i, there)
    const at = before ? spot(held, before, orderOf) : -1
    block.set(`prop:${part}.${id}.${part === "rows" ? "rowId" : "columnId"}`, id)
    block.set(orderKey(part, id), keyBetween(order(at), order(at + 1)))
    held.splice(spot(held, id, orderOf), 0, id)
    there.add(id)
  })
}

/** Whether anybody has written in the cell since it was read. */
const typedIn = (change: TableChange, row: string, col: string): boolean =>
  writtenSince(textOf(change.block, cellKey(row, col)), change.read.texts[`${change.id}#${row}:${col}`])

/** Whether the key, read from `from`, starts with one of these ids and a dot: an id may hold a dot of its own. */
function startsWithOne(key: string, from: number, ids: Set<string>): boolean {
  for (let dot = key.indexOf(".", from); dot >= 0; dot = key.indexOf(".", dot + 1)) {
    if (ids.has(key.slice(from, dot))) return true
  }
  return false
}

/** Deletes what the table holds about these rows or columns, in one pass over all it holds. */
function forget(block: YBlock, part: Side["part"], gone: Set<string>): void {
  if (!gone.size) return
  const prefix = `prop:${part}.`
  for (const key of [...block.keys()]) {
    if (key.startsWith(prefix) && startsWithOne(key, prefix.length, gone)) block.delete(key)
  }
}

/** Takes out the lines the writer removed, and gives those that stay because somebody has typed in them. */
function removeLines(change: TableChange, side: Side, across: string[]): string[] {
  const kept = new Set(side.ids)
  const stay: string[] = []
  const gone = new Set<string>()
  for (const id of side.old) {
    if (kept.has(id)) continue
    const cells = across.map((other) => (side.part === "rows" ? [id, other] : [other, id]))
    if (cells.some(([row, col]) => typedIn(change, row, col))) {
      stay.push(id)
      continue
    }
    for (const [row, col] of cells) change.block.delete(cellKey(row, col))
    gone.add(id)
  }
  forget(change.block, side.part, gone)
  return stay
}

const sameCell = (a: Delta, b: Delta): boolean =>
  plain(a) === plain(b) && a.length === b.length && a.every((run, i) => sameMarks(run.attributes, b[i].attributes))

function mergeCell(change: TableChange, key: [string, string], before: Delta, after: Delta): void {
  const [row, col] = key
  if (sameCell(before, after)) return
  const text = textOf(change.block, cellKey(row, col))
  const was = change.read.texts[`${change.id}#${row}:${col}`]
  if (!text) change.block.set(cellKey(row, col), textFrom(after))
  else if (was) mergeText({ before, after, read: was, into: target(text) })
  // The cell had no text when it was read, and somebody has given it one since.
  else addWords(text, after)
}

/** Every cell of every line there is now has a text. */
function fill(block: YBlock): void {
  const { rows, columns } = tableShape(block)
  for (const row of rows) {
    for (const col of columns) if (!textOf(block, cellKey(row, col))) block.set(cellKey(row, col), textFrom([]))
  }
}

/** The lines somebody has taken out since that the writer put words in: the words would be dropped with them. */
function returning({ old, ids }: Side, present: string[], wrote: (line: number) => boolean): string[] {
  const [read, there] = [new Set(old), new Set(present)]
  return ids.filter((id, i) => read.has(id) && !there.has(id) && wrote(i))
}

/** Gives the rows and columns that are not as the writer left them: put back, or kept. */
export function mergeTable(change: TableChange): string[] {
  const { block, before, after, shape } = change
  const columns = lines("columns", shape.columns, columnsOf(before), columnsOf(after))
  // Rows are matched on the columns both have, or a new column would make every row look new.
  const kept = new Set(columns.ids)
  const both = shape.columns.filter((id) => kept.has(id))
  const shared = (rows: Delta[][], ids: string[]): Delta[][] => {
    const at = both.map((id) => ids.indexOf(id))
    return rows.map((row) => at.map((i) => row[i] ?? []))
  }
  const rows = lines("rows", shape.rows, shared(before, shape.columns), shared(after, columns.ids))
  /** What the writer saw in the cell that is now at `r`, `c`. */
  const [wasRow, wasColumn] = [places(shape.rows), places(shape.columns)]
  const seen = (r: number, c: number): Delta => before[wasRow.get(rows.ids[r])!]?.[wasColumn.get(columns.ids[c])!] ?? []
  const wrote = (r: number, c: number): boolean => plain(after[r][c] ?? []) !== "" && !sameCell(seen(r, c), after[r][c])
  const held = tableShape(block)
  const back = new Set([
    ...returning(rows, held.rows, (r) => columns.ids.some((_, c) => wrote(r, c))),
    ...returning(columns, held.columns, (c) => rows.ids.some((_, r) => wrote(r, c))),
  ])
  arrange(block, columns, back)
  arrange(block, rows, back)
  const present = tableShape(block)
  const [hasRow, hasColumn] = [places(present.rows), places(present.columns)]
  rows.ids.forEach((row, r) => {
    columns.ids.forEach((col, c) => {
      if (!hasRow.has(row) || !hasColumn.has(col)) return
      // A line put back has lost its cells: they go in as the writer has them.
      if (back.has(row) || back.has(col)) block.set(cellKey(row, col), textFrom(after[r][c] ?? []))
      else mergeCell(change, [row, col], seen(r, c), after[r][c] ?? [])
    })
  })
  const stayed = [...removeLines(change, rows, present.columns), ...removeLines(change, columns, tableShape(block).rows)]
  fill(block)
  return [...back, ...stayed]
}
