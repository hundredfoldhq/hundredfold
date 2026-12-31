/**
 * A table's change: rows and columns are matched as blocks are, then cells are merged one at a time. What somebody
 * has typed in keeps its row and column.
 */
import { generateKeyBetween } from "fractional-indexing"
import { align, type Item } from "./align.js"
import { newId, textFrom } from "./build.js"
import { cellKey, tableShape, type TableShape, textOf, type YBlock } from "./note.js"
import type { NoteRead } from "./read.js"
import { mergeText, target, writtenSince } from "./text-merge.js"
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

/** A key between two, or after the first where two writers made the same one. */
function between(low: string | null, high: string | null): string {
  return generateKeyBetween(low, high !== null && low !== null && high <= low ? null : high)
}

/** Puts the new and the moved lines where they were written, between the lines that are still there. */
function arrange(block: YBlock, { part, old, ids, moved }: Side): void {
  ids.forEach((id, i) => {
    if (old.includes(id) && !moved.has(i)) return
    // One that somebody has taken out since stays out.
    const all = tableShape(block)[part]
    if (moved.has(i) && !all.includes(id)) return
    const now = all.filter((other) => other !== id)
    const before = ids.slice(0, i).filter((other) => now.includes(other)).at(-1)
    const at = before ? now.indexOf(before) : -1
    const order = (index: number): string | null => (now[index] ? String(block.get(orderKey(part, now[index]))) : null)
    block.set(`prop:${part}.${id}.${part === "rows" ? "rowId" : "columnId"}`, id)
    block.set(orderKey(part, id), between(order(at), order(at + 1)))
  })
}

/** Whether anybody has written in the cell since it was read. */
const typedIn = (change: TableChange, row: string, col: string): boolean =>
  writtenSince(textOf(change.block, cellKey(row, col)), change.read.texts[`${change.id}#${row}:${col}`])

function removeLines(change: TableChange, side: Side, across: string[]): void {
  for (const id of side.old) {
    if (side.ids.includes(id)) continue
    const cells = across.map((other) => (side.part === "rows" ? [id, other] : [other, id]))
    if (cells.some(([row, col]) => typedIn(change, row, col))) continue
    for (const [row, col] of cells) change.block.delete(cellKey(row, col))
    for (const key of [...change.block.keys()]) if (key.startsWith(`prop:${side.part}.${id}.`)) change.block.delete(key)
  }
}

const sameCell = (a: Delta, b: Delta): boolean =>
  plain(a) === plain(b) && a.length === b.length && a.every((run, i) => sameMarks(run.attributes, b[i].attributes))

function mergeCell(change: TableChange, key: [string, string], before: Delta, after: Delta): void {
  const [row, col] = key
  if (sameCell(before, after)) return
  const text = textOf(change.block, cellKey(row, col))
  const was = change.read.texts[`${change.id}#${row}:${col}`]
  if (text && was) mergeText({ before, after, read: was, into: target(text), elsewhere: [] })
  // The row or column has been taken out since. What was written still goes in.
  else if (!text) change.block.set(cellKey(row, col), textFrom(after))
}

/** Every cell of every line there is now has a text. */
function fill(block: YBlock): void {
  const { rows, columns } = tableShape(block)
  for (const row of rows) {
    for (const col of columns) if (!textOf(block, cellKey(row, col))) block.set(cellKey(row, col), textFrom([]))
  }
}

export function mergeTable(change: TableChange): void {
  const { block, before, after, shape } = change
  const columns = lines("columns", shape.columns, columnsOf(before), columnsOf(after))
  // Rows are matched on the columns both have, or a new column would make every row look new.
  const shared = (rows: Delta[][], ids: string[]): Delta[][] =>
    rows.map((row) => shape.columns.filter((id) => columns.ids.includes(id)).map((id) => row[ids.indexOf(id)] ?? []))
  const rows = lines("rows", shape.rows, shared(before, shape.columns), shared(after, columns.ids))
  arrange(block, columns)
  arrange(block, rows)
  rows.ids.forEach((row, r) => {
    columns.ids.forEach((col, c) => {
      const [i, j] = [shape.rows.indexOf(row), shape.columns.indexOf(col)]
      mergeCell(change, [row, col], i < 0 || j < 0 ? [] : (before[i]?.[j] ?? []), after[r][c] ?? [])
    })
  })
  const present = tableShape(block)
  removeLines(change, rows, present.columns)
  removeLines(change, columns, tableShape(block).rows)
  fill(block)
}
