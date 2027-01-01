/**
 * How much an agent may save at once, and into how long a note. A save is made within the notes helper's time, which the
 * helper ends a process to hold, so one that is too large is refused before the helper is asked, in words that stop it
 * being sent again.
 */

/**
 * What one save may send: the text of a new note, a `body` or an `append`. A note longer than this cannot be sent back as a
 * `body`, which is merged with all of it. Measured to be saved within the time with room to spare, as prose, lists, tasks,
 * headings, marked text and tables. A table costs by its cells and marked text by its marks, which lines and bytes do not
 * say.
 */
export const SAVE_LINES = 2000
export const SAVE_BYTES = 100 * 1024
export const SAVE_CELLS = 5000
export const SAVE_MARKS = 10_000
/** Adding at the end merges nothing, so a note may grow to this by `append`. */
export const GROWN_BYTES = 200 * 1024

export const TOO_MUCH = "This is too much for one save, so nothing was changed. Do not send the same again: send it in parts "
  + `of at most ${SAVE_LINES} lines, ${SAVE_BYTES / 1024} KB, ${SAVE_CELLS} table cells and ${SAVE_MARKS} formatting marks. `
  + "For a new note, create it with the first part, then add each of the rest with append."
export const TOO_LONG_FOR_BODY = "This note is too long for its text to be sent back changed, so nothing was changed. Do not "
  + "send it again: add to its end with append, or tell the person who asked."
export const TOO_LONG = "This note is too long to take that change, so nothing was changed. Do not send the same save again: "
  + "tell the person who asked."

/** The cells of a table's line, and none for any other. */
const cellsOf = (line: string): number => (line.trimStart().startsWith("|") ? line.split("|").length - 2 : 0)

/** Whether `text` is no more than one save may send. */
export function fitsASave(text: string): boolean {
  const lines = text.split("\n")
  return lines.length <= SAVE_LINES && Buffer.byteLength(text) <= SAVE_BYTES
    && (text.match(/[*_`~[$]/g)?.length ?? 0) <= SAVE_MARKS
    && lines.reduce((cells, line) => cells + cellsOf(line), 0) <= SAVE_CELLS
}

/** A note this long takes a good part of a save's time before anything is made of what was sent. */
export const isLong = (text: string): boolean => Buffer.byteLength(text) > SAVE_BYTES / 2 || text.split("\n").length > SAVE_LINES / 2
