/**
 * A person's note as Markdown, for agents, and Markdown back into the note. These work on the Yjs document alone:
 * who may, where it is stored and who is told are the caller's.
 *
 * Reading gives the text, its revision and a record to keep beside them. Saving takes that record and what was sent,
 * works out what changed between the two, and makes only that change to the note as it is by then. One save is one
 * transaction, and a text sent back as it was is none at all.
 */
import type * as Y from "yjs"
import { ensurePageNote, ensureRoot, makeBlock, type Sources } from "./build.js"
import { type CanvasBlock, PAGE, splitCanvas } from "./canvas.js"
import { type CanvasMerge, checkCanvas, mergeCanvas } from "./canvas-merge.js"
import { type Judged, judgeFiles, type Part } from "./files.js"
import { madeSince } from "./find-copy.js"
import type { BroughtBack, MergeContext } from "./change.js"
import { claim, type Container, mergeBlocks } from "./merge.js"
import { type FileAddresses, idOf, pageNotes } from "./note.js"
import { parse, type ParseOptions } from "./parse.js"
import { type NoteRead, noteFiles } from "./read.js"
import { assertSound } from "./sound.js"
import { Tree } from "./tree.js"
import { type Block, plain } from "./types.js"

export { CanvasLineError } from "./canvas.js"
export { BrokenNoteError } from "./sound.js"
export { type BroughtBack } from "./change.js"
export { type FileAddresses } from "./note.js"
export { type NoteRead, readNote, revisionOf } from "./read.js"

export interface WriteOptions extends FileAddresses {
  /** The transaction's origin, by which whoever records changes knows whose it is. */
  origin?: unknown
}

/** The pictures and files the note has, and had when it was read: one taken out since can come back. */
function filesOf(doc: Y.Doc, options: FileAddresses, was: NoteRead["files"] = {}): { sources: Sources; parsing: ParseOptions } {
  const known = new Map(Object.entries({ ...was, ...noteFiles(doc, options) }))
  return {
    sources: { sourceOf: (address) => known.get(address)?.source ?? address },
    parsing: {
      isNoteFile: (address) => known.has(address),
      isAttachment: (address) => known.get(address)?.attachment === true,
    },
  }
}

const pageContainer = (doc: Y.Doc): Container => ({
  holders: () => pageNotes(doc).map(idOf),
  lastHolder: () => idOf(ensurePageNote(doc)),
})

const NOTHING_READ: NoteRead = {
  revision: "",
  markdown: "",
  page: {},
  cards: {},
  texts: {},
  tables: {},
  blocks: [],
  files: {},
  titles: {},
  attached: [],
  listed: {},
  arrows: [],
}

interface Change {
  /** What was read, or nothing when the text is only added. */
  read: NoteRead
  before: { page: string; canvas: CanvasBlock | null }
  after: { page: string; canvas: CanvasBlock | null }
  addOnly: boolean
  /** The page's blocks, where they have been read already. */
  blocks?: Block[]
}

/** The page's Markdown and each card's, as parts that are read by themselves. */
const parts = ({ page, canvas }: Change["after"]): Part[] => [
  { part: PAGE, text: page },
  ...(canvas?.cards ?? []).map((card) => ({ part: card.name, text: card.text })),
]

export interface Saved {
  /** What had been taken out since the read and is back, with the words the writer changed. */
  broughtBack: BroughtBack[]
}

/** Makes a change in one transaction, after making sure that all of it can be made. */
function change(doc: Y.Doc, { read, before, after, addOnly, blocks: given }: Change, options: WriteOptions): Saved {
  // Files that are there now can be written for the first time, beside those there were.
  const known = { ...read, files: { ...read.files, ...noteFiles(doc, options) } }
  const { sources, parsing } = filesOf(doc, options, read.files)
  const judged: Judged = judgeFiles(known, parts(before), parts(after), parsing)
  const tree = new Tree(doc)
  const context: MergeContext = { tree, read, sources, since: madeSince(tree, read), broughtBack: [] }
  const canvas: CanvasMerge | null = after.canvas
    ? { context, before: before.canvas, after: after.canvas, judged, addOnly }
    : null
  if (canvas) checkCanvas(canvas)
  const blocks = given ?? parse(after.page, judged.after(PAGE))
  doc.transact(() => {
    const old = claim(parse(before.page, judged.before(PAGE)), read.page)
    mergeBlocks(context, pageContainer(doc), old, blocks)
    if (canvas) mergeCanvas(canvas)
  }, options.origin)
  return { broughtBack: context.broughtBack }
}

/**
 * Merges what a writer sent, made against what they read, into the note as it is now. Throws, having changed
 * nothing: `CanvasLineError` when a line of the canvas block cannot be read or names nothing, `BrokenNoteError`
 * when the note's blocks are no tree just now.
 */
export function saveNote(doc: Y.Doc, read: NoteRead, markdown: string, options: WriteOptions): Saved {
  if (markdown === read.markdown) return { broughtBack: [] }
  assertSound(doc)
  const before = splitCanvas(read.markdown)
  const sent = splitCanvas(markdown, before.canvas !== null)
  return change(doc, { read, before, after: sent, addOnly: false }, options)
}

/** Adds at the end of the page, and to the canvas. Nothing is changed or removed. */
export function appendToNote(doc: Y.Doc, markdown: string, options: WriteOptions): void {
  assertSound(doc)
  const sent = splitCanvas(markdown)
  const nothing = { page: "", canvas: null }
  change(doc, { read: NOTHING_READ, before: nothing, after: sent, addOnly: true }, options)
}

/** A first heading that says what the title already says. */
const repeats = (block: Block | undefined, title: string): boolean =>
  block?.kind === "paragraph" && block.type === "h1" && plain(block.text).trim() === title.trim()

/** Fills an empty document with a new note: a page, its canvas, and what the Markdown says. */
export function writeNote(doc: Y.Doc, note: { title: string; markdown: string }, options: WriteOptions): void {
  const sent = splitCanvas(note.markdown)
  const parsed = parse(sent.page, filesOf(doc, options).parsing)
  const blocks = repeats(parsed[0], note.title) ? parsed.slice(1) : parsed
  // A canvas line that names nothing refuses the note before anything is made of it.
  if (sent.canvas) {
    const context = { tree: new Tree(doc), read: NOTHING_READ } as MergeContext
    const { parsing } = filesOf(doc, options)
    const judged = judgeFiles(NOTHING_READ, [], [], parsing)
    checkCanvas({ context, before: null, after: sent.canvas, judged, addOnly: true })
  }
  doc.transact(() => {
    ensureRoot(doc, note.title)
    const card = ensurePageNote(doc)
    const nothing = { page: "", canvas: null }
    change(doc, { read: NOTHING_READ, before: nothing, after: sent, addOnly: true, blocks }, options)
    // The editor needs a line to type on.
    if (!blocks.length) {
      const line = { kind: "paragraph" as const, type: "text" as const, text: [], children: [] }
      new Tree(doc).push(idOf(makeBlock(doc, line, filesOf(doc, options).sources)), idOf(card))
    }
  }, options.origin)
}
