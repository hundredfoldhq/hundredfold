/**
 * How much an agent may save at once. A save is made within the notes helper's time, which the helper ends a process to
 * hold, so one that is too large has to be refused in words that stop it being sent again.
 */

/**
 * What one save may add. Measured to be saved within the time, with room to spare, as prose, lists, tasks, headings, marked
 * text and tables. A table costs by its cells, which lines and bytes do not say.
 */
export const ADDED_LINES = 500
export const ADDED_BYTES = 50 * 1024
export const ADDED_CELLS = 3000
/** Lines of the canvas block. Each is a card, a text or an arrow to be placed, and costs many times a line of the page. */
export const ADDED_CANVAS = 200

/** From here a note is long enough that a save into it may take longer than a save has. */
export const LONG_LINES = 1000
export const LONG_BYTES = 100 * 1024

export const TOO_MUCH = "This is too much for one save, so nothing was changed. Do not send the same again: send what is new in parts "
  + `of at most ${ADDED_LINES} lines, ${ADDED_BYTES / 1024} KB, ${ADDED_CELLS} table cells and ${ADDED_CANVAS} cards, texts and arrows of the canvas. For a new note, create it with the first part, then add each of the rest with append.`
export const TOO_LONG = "This note is too long to take that change for now, so nothing was changed. Do not send the same save again: "
  + "tell the person who asked."
export const TOO_LONG_TO_CHANGE = "This note is too long for its text to be changed, so nothing was changed. Do not send the "
  + "same save again. You can still add to its end with append. Tell the person who asked that what is there could not be changed."

/** The cells of a table's line, and none for any other. */
const cellsOf = (line: string): number => (line.trimStart().startsWith("|") ? line.split("|").length - 2 : 0)

/** The start of a line of the canvas block, before what it says. A line break in what it says is written as `\\n`. */
const CANVAS = /^\s*(?:(?:card|text)\s+[\w-]+\s*:|arrow\s+[\w-]+\s*->)\s*/

interface Size {
  lines: number
  bytes: number
  cells: number
  canvas: number
}

/** Counts a line in, and for one of the canvas every line of what it says. */
function count(size: Size, line: string): void {
  const held = CANVAS.exec(line)
  const within = held ? line.slice(held[0].length).split("\\n") : [line]
  size.lines += within.length
  size.bytes += Buffer.byteLength(line) + 1
  size.cells += within.reduce((cells, one) => cells + cellsOf(one), 0)
  size.canvas += held ? 1 : 0
}

/** Where the canvas block's reader ends a line too. */
const LINE_END = /\r\n?|\n/

/** Whether `text` holds more that is not in `had`, line for line, than one save may add. */
export function addsTooMuch(text: string, had = ""): boolean {
  const known = new Map<string, number>()
  for (const line of had.split(LINE_END)) known.set(line, (known.get(line) ?? 0) + 1)
  const size: Size = { lines: 0, bytes: 0, cells: 0, canvas: 0 }
  for (const line of text.split(LINE_END)) {
    const left = known.get(line) ?? 0
    if (left > 0) known.set(line, left - 1)
    else count(size, line)
  }
  return size.lines > ADDED_LINES || size.bytes > ADDED_BYTES || size.cells > ADDED_CELLS || size.canvas > ADDED_CANVAS
}

export const isLong = (text: string): boolean => Buffer.byteLength(text) > LONG_BYTES || text.split("\n").length > LONG_LINES
