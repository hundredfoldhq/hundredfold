/**
 * How much an agent may save at once. A save is made within the notes helper's time, which the helper ends a process to
 * hold, so one that is too large has to be refused in words that stop it being sent again.
 */
import { MAX_BLOCK_DEPTH } from "./block-depth.js"

/**
 * What one save may add of each kind, by itself. Each was measured to be saved within the time with room to spare. They
 * are the same time, so a save that mixes them may add only a part of each, the parts coming to no more than one whole.
 * Lines are those that are neither a table's nor the canvas's. A table costs by its cells, and marked text far more than
 * plain, which lines and bytes do not say.
 */
export const ADDED_LINES = 2000
export const ADDED_CELLS = 5000
/** Lines of the canvas block. Each is a card, a text or an arrow to be placed. */
export const ADDED_CANVAS = 200
/** Characters that may open or close formatting. */
export const ADDED_MARKS = 10_000
export const ADDED_BYTES = 100 * 1024
/** A narrow table's row costs as much as this many cells all the same. */
const ROW_CELLS = 4
/** From here a note is long enough that a save into it may take longer than a save has. Cards cost more than lines. */
export const LONG_LINES = 1000
export const LONG_BYTES = 100 * 1024
export const LONG_CANVAS = 400

export const TOO_MUCH = "This is too much for one save, so nothing was changed. Do not send the same again: send what is new in parts. "
  + `One part holds at most ${ADDED_LINES} lines, or ${ADDED_CELLS} table cells, or ${ADDED_CANVAS} cards, texts, apps and arrows of the canvas, `
  + `or ${ADDED_MARKS} formatting marks; these share the room, so a part with half as many of one holds half as many of another. `
  + `No part is over ${ADDED_BYTES / 1024} KB. For a new note, create it with the first part, then add each of the rest with append.`
/**
 * For a save that could not be made whatever the counts above said of it: the helper could not, or the note can grow no
 * further. The first is for text being added, the second for a note's text being changed.
 */
export const TOO_LARGE = "This is too large to save, so nothing was changed. Do not send the same again: send it in smaller "
  + "parts, and for a new note create it with a small first part. If a small part is refused too, tell the person who asked."
export const TOO_LARGE_A_CHANGE = "This change is too large to save, so nothing was changed. Do not send the same again: change "
  + "less of the text at a time, and use append only for text that is new. If a small change is refused too, tell the person "
  + "who asked."
export const TOO_REWRITTEN = "This changes too much of the note at once for each part to be kept in its place, so nothing was "
  + "changed. Do not send the same again: change a few hundred lines or table rows at a time."
export const TOO_LONG = "This note is too long to take that change for now, so nothing was changed. Do not send the same save again: "
  + "tell the person who asked."
export const TOO_LONG_TO_CHANGE = "This note is too long for its text to be changed, so nothing was changed. Do not send the "
  + "same save again. Text added with append may still be taken, unless the note is full. Tell the person who asked that what "
  + "is there could not be changed."

export const TOO_DEEP = "A note's blocks go only so deep, and this would take them further, so nothing was changed. Do not "
  + "send the same again: write it with less standing under one another."

/** The quote and list marks a line starts with, each of which puts what follows one block further down. */
const OPENING = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)))+/
const MARK = />|[-+*]|\d+[.)]/g
/** A line of one of these, spaced or not, is a divider and no list. */
const DIVIDER = /^[ \t]{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/

/** The quote marks a line starts with, and the spaces among and after them. */
const QUOTES = /^(?:[ \t]*>)*[ \t]*/
const INDENT = /^[ \t]*/

/**
 * How far down what a line says would stand, as far as its start tells: one block for each mark, and for a line with any,
 * at least one for each four spaces it is set in, since that is what stands it under the lines above.
 */
function marksBefore(line: string): number {
  const quotes = QUOTES.exec(line)![0]
  const said = line.slice(quotes.length)
  const quoted = quotes.split(">").length - 1
  const marks = DIVIDER.test(said) ? quoted : (OPENING.exec(line)?.[0].match(MARK)?.length ?? 0)
  if (!marks) return 0
  const setIn = INDENT.exec(line)![0].length + (quoted ? Math.max(0, quotes.length - quotes.lastIndexOf(">") - 2) : 0)
  return marks + Math.floor(setIn / 4)
}

/** A table's row has a pipe between its cells, and may be written with one before and after them or without. */
const PIPE = /(?<!\\)\|/g

/** The cells a line writes, and none for a line with no pipe. */
function cellsOf(line: string): number {
  // A backslash that escapes a backslash leaves the pipe after it a divider.
  const row = line.trim().replaceAll("\\\\", "")
  const pipes = row.match(PIPE)?.length ?? 0
  if (pipes === 0) return 0
  return Math.max(1, pipes + 1 - (row.startsWith("|") ? 1 : 0) - (/(?<!\\)\|$/.test(row) ? 1 : 0))
}

/** One cell of the line under a table's first row. */
const RULE = /^:?-+:?$/

/**
 * Whether the line is the one under a table's first row, which makes the two of them a table. Asked cell by cell, in time
 * that grows with the line: this runs on the gateway's own thread, on whatever it was sent.
 */
function isDivider(line: string): boolean {
  const row = line.trim()
  if (!row.includes("|") && !row.includes(":")) return false
  const cells = row.split("|").map((cell) => cell.trim())
  if (cells[0] === "") cells.shift()
  if (cells.at(-1) === "") cells.pop()
  return cells.length > 0 && cells.every((cell) => RULE.test(cell))
}

/** What ends a table besides an empty line: the start of another kind of block. */
const OTHER_BLOCK = /^\s*(?:#{1,6}\s|>|```|~~~|[-*+]\s|\d+[.)]\s|<)/

/**
 * For each line of a table, the cells its row comes to: every row is filled out to the widest, so a table costs its rows
 * times that, whatever each line writes. Nothing for a line that is in none. `area` is all the tables' cells together.
 */
function tablesIn(lines: readonly string[]): { widths: Array<number | undefined>; area: number } {
  const widths: Array<number | undefined> = []
  let area = 0
  for (let at = 1; at < lines.length; at++) {
    if (!isDivider(lines[at]!) || !lines[at - 1]!.trim()) continue
    let end = at + 1
    while (end < lines.length && lines[end]!.trim() && !OTHER_BLOCK.test(lines[end]!)) end++
    const rows = lines.slice(at - 1, end)
    const width = rows.reduce((most, row) => Math.max(most, cellsOf(row)), ROW_CELLS)
    for (let i = at - 1; i < end; i++) widths[i] = width
    area += width * rows.length
    at = end
  }
  return { widths, area }
}

/** The start of a line of the canvas block, before what it says. A line break in what it says is written as `\\n`. */
const CANVAS = /^\s*(?:(?:card|text|app)\s+[\w-]+\s*:|arrow\s+[\w-]+\s*->)\s*/

interface Size {
  lines: number
  bytes: number
  cells: number
  canvas: number
  marks: number
  /** The fences not counted yet: a canvas block's own two, so that a whole part of it is one. */
  fences: number
}

/** Counts a line in, and for one of the canvas every line of what it says. `width`: that of the table it is in. */
function count(size: Size, line: string, width: number | undefined): void {
  size.bytes += Buffer.byteLength(line) + 1
  if (size.fences && /^\s*```/.test(line)) {
    size.fences -= 1
    return
  }
  size.marks += line.match(/[*_`~[$]/g)?.length ?? 0
  const held = CANVAS.exec(line)
  if (!held) return countRow(size, line, width)
  size.canvas += 1
  const within = line.slice(held[0].length).split("\\n")
  const inside = tablesIn(within)
  within.forEach((one, at) => countRow(size, one, inside.widths[at], at === 0))
}

/** A table's row by its cells, and any other line as a line, unless the canvas has counted it already. */
function countRow(size: Size, line: string, width: number | undefined, counted = false): void {
  const cells = width ?? cellsOf(line)
  if (cells > 0) size.cells += Math.max(cells, ROW_CELLS)
  else if (!counted) size.lines += 1
}

/** Where the canvas block's reader ends a line too. */
const LINE_END = /\r\n?|\n/

/** Whether `text` holds more that is not in `had`, line for line, than `saves` saves may add between them. */
export function addsTooMuch(text: string, had = "", saves = 1): boolean {
  // Asked first, before any line is looked at: what is not in `had` is at least what `text` has over it.
  if (Buffer.byteLength(text) - Buffer.byteLength(had) > saves * ADDED_BYTES + 1) return true
  const before = had.split(LINE_END)
  const known = new Map<string, number>()
  for (const line of before) known.set(line, (known.get(line) ?? 0) + 1)
  const size: Size = { lines: 0, bytes: 0, cells: 0, canvas: 0, marks: 0, fences: 2 }
  const lines = text.split(LINE_END)
  const tables = tablesIn(lines)
  lines.forEach((line, at) => {
    const left = known.get(line) ?? 0
    if (left > 0) known.set(line, left - 1)
    else count(size, line, tables.widths[at])
  })
  // A column added to a table fills every row of it, those that are as they were as well.
  const cells = Math.max(size.cells, tables.area - tablesIn(before).area)
  const share = size.lines / ADDED_LINES + cells / ADDED_CELLS + size.canvas / ADDED_CANVAS + size.marks / ADDED_MARKS
  return share > saves || size.bytes > saves * ADDED_BYTES
}

export function isLong(text: string): boolean {
  const lines = text.split(LINE_END)
  return Buffer.byteLength(text) > LONG_BYTES || lines.length > LONG_LINES
    || lines.filter((line) => CANVAS.test(line)).length > LONG_CANVAS || tablesIn(lines).area > ADDED_CELLS
}

/** What a line says as Markdown: itself, or for one of the canvas block every line of what it says. */
function saidBy(line: string): string[] {
  const held = CANVAS.exec(line)
  return held ? line.slice(held[0].length).split("\\n") : [line]
}

/**
 * Whether a line of `text` that is not in `had` starts further down than a note's blocks go. Asked before the
 * text is read into blocks, so that nothing is made of it. What reaches that depth otherwise is asked about once made.
 */
export function startsTooDeep(text: string, had = ""): boolean {
  const known = new Set(had.split(LINE_END))
  return text.split(LINE_END).some((line) => !known.has(line) && saidBy(line).some((said) => marksBefore(said) > MAX_BLOCK_DEPTH))
}
