/**
 * A table's change: rows and columns are matched as blocks are, then cells are merged one at a time. What somebody
 * has typed in keeps its row and column.
 */
import { align, type Item } from "./align.js"
import { newId, textFrom } from "./build.js"
import { keyBetween } from "./order-keys.js"
import { cellKey, tableShape, type TableShape, textOf, type YBlock } from "./note.js"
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
  const { pairs, moved } = align(items(before), items(after))
  return { part, old, moved, ids: after.map((_, i) => (pairs.has(i) ? old[pairs.get(i)!] : newId())) }
}

const orderKey = (part: string, id: string): string => `prop:${part}.${id}.order`

/**
 * Puts the new, the moved and the returning lines where they were written, between the lines that are still there.
 */
function arrange(block: YBlock, { part, old, ids, moved }: Side, back: Set<string>): void {
  ids.forEach((id, i) => {
    if (old.includes(id) && !moved.has(i) && !back.has(id)) return
    // One that somebody has taken out since stays out, unless the writer wrote in it.
    const all = tableShape(block)[part]
    if (moved.has(i) && !all.includes(id) && !back.has(id)) return
    const now = all.filter((other) => other !== id)
    const before = ids.slice(0, i).filter((other) => now.includes(other)).at(-1)
    const at = before ? now.indexOf(before) : -1
    const order = (index: number): string | null => (now[index] ? String(block.get(orderKey(part, now[index]))) : null)
    block.set(`prop:${part}.${id}.${part === "rows" ? "rowId" : "columnId"}`, id)
    block.set(orderKey(part, id), keyBetween(order(at), order(at + 1)))
  })
}

/** Whether anybody has written in the cell since it was read. */
const typedIn = (change: TableChange, row: string, col: string): boolean =>
  writtenSince(textOf(change.block, cellKey(row, col)), change.read.texts[`${change.id}#${row}:${col}`])

/** Takes out the lines the writer removed, and gives those that stay because somebody has typed in them. */
function removeLines(change: TableChange, side: Side, across: string[]): string[] {
  const stay: string[] = []
  for (const id of side.old) {
    if (side.ids.includes(id)) continue
    const cells = across.map((other) => (side.part === "rows" ? [id, other] : [other, id]))
    if (cells.some(([row, col]) => typedIn(change, row, col))) {
      stay.push(id)
      continue
    }
    for (const [row, col] of cells) change.block.delete(cellKey(row, col))
    for (const key of [...change.block.keys()]) if (key.startsWith(`prop:${side.part}.${id}.`)) change.block.delete(key)
  }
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
  return ids.filter((id, i) => old.includes(id) && !present.includes(id) && wrote(i))
}

/** Gives the rows and columns that are not as the writer left them: put back, or kept. */
export function mergeTable(change: TableChange): string[] {
  const { block, before, after, shape } = change
  const columns = lines("columns", shape.columns, columnsOf(before), columnsOf(after))
  // Rows are matched on the columns both have, or a new column would make every row look new.
  const shared = (rows: Delta[][], ids: string[]): Delta[][] =>
    rows.map((row) => shape.columns.filter((id) => columns.ids.includes(id)).map((id) => row[ids.indexOf(id)] ?? []))
  const rows = lines("rows", shape.rows, shared(before, shape.columns), shared(after, columns.ids))
  /** What the writer saw in the cell that is now at `r`, `c`. */
  const seen = (r: number, c: number): Delta =>
    before[shape.rows.indexOf(rows.ids[r])]?.[shape.columns.indexOf(columns.ids[c])] ?? []
  const wrote = (r: number, c: number): boolean => plain(after[r][c] ?? []) !== "" && !sameCell(seen(r, c), after[r][c])
  const held = tableShape(block)
  const back = new Set([
    ...returning(rows, held.rows, (r) => columns.ids.some((_, c) => wrote(r, c))),
    ...returning(columns, held.columns, (c) => rows.ids.some((_, r) => wrote(r, c))),
  ])
  arrange(block, columns, back)
  arrange(block, rows, back)
  const present = tableShape(block)
  rows.ids.forEach((row, r) => {
    columns.ids.forEach((col, c) => {
      if (!present.rows.includes(row) || !present.columns.includes(col)) return
      // A line put back has lost its cells: they go in as the writer has them.
      if (back.has(row) || back.has(col)) block.set(cellKey(row, col), textFrom(after[r][c] ?? []))
      else mergeCell(change, [row, col], seen(r, c), after[r][c] ?? [])
    })
  })
  const stayed = [...removeLines(change, rows, present.columns), ...removeLines(change, columns, tableShape(block).rows)]
  fill(block)
  return [...back, ...stayed]
}
