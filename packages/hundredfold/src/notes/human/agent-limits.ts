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

/** From here a note is long enough that a save into it may take longer than a save has. */
export const LONG_LINES = 1000
export const LONG_BYTES = 100 * 1024

export const TOO_MUCH = "This is too much for one save, so nothing was changed. Do not send the same again: send what is new in parts "
  + `of at most ${ADDED_LINES} lines, ${ADDED_BYTES / 1024} KB and ${ADDED_CELLS} table cells. For a new note, create it with the first part, then add each of the rest with append.`
export const TOO_LONG = "This note is too long to take that change for now, so nothing was changed. Do not send the same save again: "
  + "tell the person who asked."

/** The cells of a table's line, and none for any other. */
const cellsOf = (line: string): number => (line.trimStart().startsWith("|") ? line.split("|").length - 2 : 0)

/** Whether `text` holds more that is not in `had`, line for line, than one save may add. */
export function addsTooMuch(text: string, had = ""): boolean {
  const known = new Map<string, number>()
  for (const line of had.split("\n")) known.set(line, (known.get(line) ?? 0) + 1)
  let lines = 0
  let bytes = 0
  let cells = 0
  for (const line of text.split("\n")) {
    const left = known.get(line) ?? 0
    if (left > 0) {
      known.set(line, left - 1)
      continue
    }
    lines += 1
    bytes += Buffer.byteLength(line) + 1
    cells += cellsOf(line)
  }
  return lines > ADDED_LINES || bytes > ADDED_BYTES || cells > ADDED_CELLS
}

export const isLong = (text: string): boolean => Buffer.byteLength(text) > LONG_BYTES || text.split("\n").length > LONG_LINES
