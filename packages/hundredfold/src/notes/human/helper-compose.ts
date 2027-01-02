/**
 * The rich note an agents' note would make (specs/025-notes-canvas, FR-013): built in the helper from its Markdown as
 * `create_note` builds one, within the limits a note has, and stored nowhere. A preview shows it, and a copy is it.
 */
import * as Y from "yjs"
import { fileKey, fileSources } from "./file-sources.js"
import { NoteDoc, type Log } from "./helper-note.js"
import { drawnNote, filesOf, type DrawnNote } from "./helper-works.js"
import { copyContent } from "./live-copy.js"
import { splitCanvas } from "./markdown/canvas.js"
import { type Difference, sentences } from "./markdown/differences.js"
import { CanvasLineError, writeNote } from "./markdown/index.js"
import { tooDeep } from "./repair.js"

/** What a picture's address in the Markdown is to be: one of the new note's own files, or kept as written, and why. */
export type PictureAt = [address: string, as: { source: string } | { why: Difference }]

export interface CopyRequest {
  title: string
  markdown: string
  pictures: PictureAt[]
}

export interface Composed extends DrawnNote {
  /** The addresses in `markdown` that are pictures the copy will hold: where each is now, as there is no copy yet. */
  pictures: string[]
  /** The new note's document. */
  state: Uint8Array
  /** The sources of the files it holds. */
  files: string[]
  /** What will look different, in words. */
  differences: string[]
}

export type ComposeResult = Composed | { refused: "large" | "deep" }

/** The picture lines that stand for files of the new note, and what is said of the others. */
function picturesOf(pictures: readonly PictureAt[]) {
  const taken = new Map<string, string>()
  const why = new Map<string, Difference>()
  for (const [address, as] of pictures) {
    if ("source" in as) taken.set(address, as.source)
    else why.set(address, as.why)
  }
  return { taken, why }
}

/** What is drawn, with each picture the copy will hold shown from where it is now. */
function shownFromHere(drawn: DrawnNote, noteId: string, taken: ReadonlyMap<string, string>): DrawnNote & { pictures: string[] } {
  let { markdown } = drawn
  const pictures: string[] = []
  for (const [address, source] of taken) {
    const parts = markdown.split(filesOf(noteId).fileAddress(source))
    if (parts.length === 1) continue
    markdown = parts.join(address)
    pictures.push(address)
  }
  return { ...drawn, markdown, pictures }
}

export function composeNote(noteId: string, { title, markdown, pictures }: CopyRequest, log: Log): ComposeResult {
  const doc = new NoteDoc(noteId, [], log)
  const { taken, why } = picturesOf(pictures)
  const met = new Set<Difference>()
  const write = (canvasAsCode: boolean) => doc.commit({}, (copy) => {
    const options = { ...filesOf(noteId), differs: (what: Difference) => void met.add(what), whyNotTaken: (address: string) => why.get(address) }
    writeNote(copy, { title, markdown }, options, { pictures: taken, canvasAsCode, wholeFile: true })
    return tooDeep(copy) > 0
  })
  let written
  try {
    written = write(false)
    if (splitCanvas(markdown).canvas) met.add("canvas")
  } catch (error) {
    // A line of the block that cannot be read: nothing of the note is dropped for it, so the block is kept as code.
    if (!(error instanceof CanvasLineError)) throw error
    met.clear()
    written = write(true)
    met.add("canvasAsCode")
  }
  if ("refused" in written.admitted) return { refused: "large" }
  if (written.result) return { refused: "deep" }
  const made = doc.copy()
  const afresh = new Y.Doc()
  copyContent(made, afresh)
  const files = fileSources(afresh).filter((source) => fileKey(source) !== undefined)
  return { ...shownFromHere(drawnNote(made, noteId), noteId, taken), state: Y.encodeStateAsUpdate(afresh), files, differences: sentences(met) }
}
