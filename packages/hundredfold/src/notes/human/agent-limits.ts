/**
 * How much an agent may save at once. A save is made within the notes helper's time, which the helper ends a process to
 * hold, so one that is too large has to be refused in words that stop it being sent again.
 */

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
  + `One part holds at most ${ADDED_LINES} lines, or ${ADDED_CELLS} table cells, or ${ADDED_CANVAS} cards, texts and arrows of the canvas, `
  + `or ${ADDED_MARKS} formatting marks; these share the room, so a part with half as many of one holds half as many of another. `
  + `No part is over ${ADDED_BYTES / 1024} KB. For a new note, create it with the first part, then add each of the rest with append.`
/** For a save the helper could not make, whatever the counts above said of it. */
export const TOO_LARGE = "This is too large to save, so nothing was changed. Do not send the same again: send what is new in "
  + "smaller parts with append, and for a new note create it with a small first part. If a small part is refused too, the "
  + "note can take no more: tell the person who asked."
export const TOO_LONG = "This note is too long to take that change for now, so nothing was changed. Do not send the same save again: "
  + "tell the person who asked."
export const TOO_LONG_TO_CHANGE = "This note is too long for its text to be changed, so nothing was changed. Do not send the "
  + "same save again. You can still add to its end with append. Tell the person who asked that what is there could not be changed."

/** A table's row has a pipe between its cells, and may be written with one before and after them or without. */
const PIPE = /(?<!\\)\|/g

/** The cells of a table's line, and none for a line with no pipe. */
function cellsOf(line: string): number {
  const row = line.trim()
  const pipes = row.match(PIPE)?.length ?? 0
  if (pipes === 0) return 0
  return Math.max(1, pipes + 1 - (row.startsWith("|") ? 1 : 0) - (/(?<!\\)\|$/.test(row) ? 1 : 0))
}

/** The start of a line of the canvas block, before what it says. A line break in what it says is written as `\\n`. */
const CANVAS = /^\s*(?:(?:card|text)\s+[\w-]+\s*:|arrow\s+[\w-]+\s*->)\s*/

interface Size {
  lines: number
  bytes: number
  cells: number
  canvas: number
  marks: number
  /** The fences not counted yet: a canvas block's own two, so that a whole part of it is one. */
  fences: number
}

/** Counts a line in, and for one of the canvas every line of what it says. */
function count(size: Size, line: string): void {
  size.bytes += Buffer.byteLength(line) + 1
  if (size.fences && /^\s*```/.test(line)) {
    size.fences -= 1
    return
  }
  size.marks += line.match(/[*_`~[$]/g)?.length ?? 0
  const held = CANVAS.exec(line)
  if (held) size.canvas += 1
  const within = held ? line.slice(held[0].length).split("\\n") : [line]
  within.forEach((one, at) => {
    const cells = cellsOf(one)
    if (cells > 0) size.cells += Math.max(cells, ROW_CELLS)
    else if (!held || at > 0) size.lines += 1
  })
}

/** Where the canvas block's reader ends a line too. */
const LINE_END = /\r\n?|\n/

/** Whether `text` holds more that is not in `had`, line for line, than one save may add. */
export function addsTooMuch(text: string, had = ""): boolean {
  const known = new Map<string, number>()
  for (const line of had.split(LINE_END)) known.set(line, (known.get(line) ?? 0) + 1)
  const size: Size = { lines: 0, bytes: 0, cells: 0, canvas: 0, marks: 0, fences: 2 }
  for (const line of text.split(LINE_END)) {
    const left = known.get(line) ?? 0
    if (left > 0) known.set(line, left - 1)
    else count(size, line)
  }
  const share = size.lines / ADDED_LINES + size.cells / ADDED_CELLS + size.canvas / ADDED_CANVAS + size.marks / ADDED_MARKS
  return share > 1 || size.bytes > ADDED_BYTES
}

export function isLong(text: string): boolean {
  const lines = text.split(LINE_END)
  return Buffer.byteLength(text) > LONG_BYTES || lines.length > LONG_LINES
    || lines.filter((line) => CANVAS.test(line)).length > LONG_CANVAS
}
