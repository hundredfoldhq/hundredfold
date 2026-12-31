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
import { type CanvasBlock, splitCanvas } from "./canvas.js"
import { type CanvasMerge, checkCanvas, mergeCanvas } from "./canvas-merge.js"
import type { MergeContext } from "./change.js"
import { claim, type Container, mergeBlocks } from "./merge.js"
import { addressOf, blocksOf, type FileAddresses, flavourOf, idOf, pageNotes, textOf } from "./note.js"
import { parse, type ParseOptions } from "./parse.js"
import type { NoteRead } from "./read.js"
import { type Copy, copyIn } from "./text-merge.js"
import { Tree } from "./tree.js"
import { type Block, plain } from "./types.js"
import { unitKeys } from "./ytext.js"

export { CanvasLineError } from "./canvas.js"
export { type FileAddresses } from "./note.js"
export { type NoteRead, readNote, revisionOf } from "./read.js"

export interface WriteOptions extends FileAddresses {
  /** The transaction's origin, by which whoever records changes knows whose it is. */
  origin?: unknown
}

/** The pictures and files the note has, by the address each is read at. */
function filesOf(doc: Y.Doc, options: FileAddresses): { sources: Sources; parsing: ParseOptions } {
  const known = new Map<string, string>()
  for (const block of blocksOf(doc).values()) {
    const flavour = flavourOf(block)
    if (flavour !== "affine:image" && flavour !== "affine:attachment") continue
    known.set(addressOf(block, options), String(block.get("prop:sourceId") ?? ""))
  }
  return {
    sources: { sourceOf: (address) => known.get(address) ?? address },
    parsing: { isNoteFile: (address) => known.has(address) },
  }
}

/** Texts holding characters that were not there when the note was read. */
function newTexts(doc: Y.Doc, read: NoteRead): Copy[] {
  const known = new Set(Object.values(read.texts).flatMap(({ runs }) => unitKeys(runs)))
  const out: Copy[] = []
  for (const block of blocksOf(doc).values()) {
    const text = textOf(block)
    if (!text) continue
    const copy = copyIn(text, known)
    if (copy.fresh.some(Boolean)) out.push(copy)
  }
  return out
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
  arrows: [],
}

interface Change {
  /** What was read, or nothing when the text is only added. */
  read: NoteRead
  before: { page: string; canvas: CanvasBlock | null }
  after: { canvas: CanvasBlock | null }
  blocks: Block[]
  addOnly: boolean
}

/** Makes a change in one transaction, after making sure that all of it can be made. */
function change(doc: Y.Doc, { read, before, after, blocks, addOnly }: Change, options: WriteOptions): void {
  const { sources, parsing } = filesOf(doc, options)
  const context: MergeContext = { tree: new Tree(doc), read, sources, elsewhere: newTexts(doc, read) }
  const canvas: CanvasMerge | null = after.canvas
    ? { context, before: before.canvas, after: after.canvas, options: parsing, addOnly }
    : null
  if (canvas) checkCanvas(canvas)
  doc.transact(() => {
    const old = claim(parse(before.page, parsing), read.page)
    mergeBlocks(context, pageContainer(doc), old, blocks)
    if (canvas) mergeCanvas(canvas)
  }, options.origin)
}

/**
 * Merges what a writer sent, made against what they read, into the note as it is now. Throws `CanvasLineError`,
 * having changed nothing, when a line of the canvas block cannot be read or names nothing.
 */
export function saveNote(doc: Y.Doc, read: NoteRead, markdown: string, options: WriteOptions): void {
  if (markdown === read.markdown) return
  const before = splitCanvas(read.markdown)
  const sent = splitCanvas(markdown, before.canvas !== null)
  const blocks = parse(sent.page, filesOf(doc, options).parsing)
  change(doc, { read, before, after: sent, blocks, addOnly: false }, options)
}

/** Adds at the end of the page, and to the canvas. Nothing is changed or removed. */
export function appendToNote(doc: Y.Doc, markdown: string, options: WriteOptions): void {
  const sent = splitCanvas(markdown)
  const blocks = parse(sent.page, filesOf(doc, options).parsing)
  const nothing = { page: "", canvas: null }
  change(doc, { read: NOTHING_READ, before: nothing, after: sent, blocks, addOnly: true }, options)
}

/** A first heading that says what the title already says. */
const repeats = (block: Block | undefined, title: string): boolean =>
  block?.kind === "paragraph" && block.type === "h1" && plain(block.text).trim() === title.trim()

/** Fills an empty document with a new note: a page, its canvas, and what the Markdown says. */
export function writeNote(doc: Y.Doc, note: { title: string; markdown: string }, options: WriteOptions): void {
  const sent = splitCanvas(note.markdown)
  const parsed = parse(sent.page, filesOf(doc, options).parsing)
  const blocks = repeats(parsed[0], note.title) ? parsed.slice(1) : parsed
  doc.transact(() => {
    ensureRoot(doc, note.title)
    const card = ensurePageNote(doc)
    const nothing = { page: "", canvas: null }
    change(doc, { read: NOTHING_READ, before: nothing, after: sent, blocks, addOnly: true }, options)
    // The editor needs a line to type on.
    if (!blocks.length) {
      const line = { kind: "paragraph" as const, type: "text" as const, text: [], children: [] }
      new Tree(doc).push(idOf(makeBlock(doc, line, filesOf(doc, options).sources)), idOf(card))
    }
  }, options.origin)
}
