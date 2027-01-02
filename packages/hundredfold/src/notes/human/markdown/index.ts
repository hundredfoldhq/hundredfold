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
import { assertOneCanvas, type CanvasBlock, splitCanvas } from "./canvas.js"
import { type CanvasMerge, checkCanvas, mergeCanvas } from "./canvas-merge.js"
import { madeSince } from "./find-copy.js"
import { type BroughtBack, type MergeContext, type Removed, settle } from "./change.js"
import { mentions } from "./mentioned.js"
import { claim, type Container, mergeBlocks } from "./merge.js"
import { blocksOf, eitherForm, type FileAddresses, idOf, pageNotes, sourceOf } from "./note.js"
import { parse, type ParseOptions } from "./parse.js"
import { hasCanvas, type NoteRead, noteFiles } from "./read.js"
import { assertSound } from "./sound.js"
import { Tree } from "./tree.js"
import { type Block, plain } from "./types.js"

export { CanvasLineError } from "./canvas.js"
export { BrokenNoteError } from "./sound.js"
export { type BroughtBack, type Removed } from "./change.js"
export { type FileAddresses } from "./note.js"
export { type NoteRead, readNote, revisionOf } from "./read.js"

export interface WriteOptions extends FileAddresses {
  /** The transaction's origin, by which whoever records changes knows whose it is. */
  origin?: unknown
}

/** What a reader of Markdown is told of what the note will not show as it was written. */
type Telling = Pick<ParseOptions, "differs" | "whyNotTaken"> & {
  /** Addresses the note knows as pictures it shows, and as nothing else: a link cannot lead to one. */
  picturesOnly?: Pick<ReadonlySet<string>, "has">
}

/** The pictures and files the note has, and had when it was read: one taken out since can come back. */
function filesOf(doc: Y.Doc, options: FileAddresses & Telling, was: NoteRead["files"] = {}): { sources: Sources; parsing: ParseOptions } {
  const known = new Map(Object.entries({ ...was, ...noteFiles(doc, options) }))
  return {
    sources: { sourceOf: (address) => known.get(address)?.source ?? address },
    parsing: {
      isNoteFile: (address) => !options.picturesOnly?.has(address) && eitherForm((one) => known.has(one), address),
      isPicture: (address) => known.get(address)?.attachment === false,
      isAttachment: (address) => known.get(address)?.attachment === true,
      differs: options.differs,
      whyNotTaken: options.whyNotTaken,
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
  /** The whole text that was sent. */
  markdown: string
}

export interface Saved {
  /** What had been taken out since the read and is back, with the words the writer changed. */
  broughtBack: BroughtBack[]
  /** The files and pictures that went, for the answer to the writer. */
  removed: Removed[]
}

/** Makes a change in one transaction, after making sure that all of it can be made. */
function change(doc: Y.Doc, { read, before, after, addOnly, blocks: given, markdown }: Change, options: WriteOptions & Telling): Saved {
  const { sources, parsing } = filesOf(doc, options, read.files)
  const tree = new Tree(doc)
  const context: MergeContext = {
    tree,
    read,
    sources,
    since: madeSince(tree, read),
    broughtBack: [],
    removed: [],
    leaving: [],
    files: options,
    mentioned: mentions(markdown, [after.page, ...(after.canvas?.cards ?? []).map((card) => card.text)]),
  }
  const canvas: CanvasMerge | null = after.canvas
    ? { context, before: before.canvas, after: after.canvas, parsing, addOnly }
    : null
  if (canvas) checkCanvas(canvas)
  const blocks = given ?? parse(after.page, parsing)
  doc.transact(() => {
    const old = claim(parse(before.page, parsing), read.page)
    mergeBlocks(context, pageContainer(doc), old, blocks)
    if (canvas) mergeCanvas(canvas)
    settle(context)
  }, options.origin)
  // A file or picture was only removed if its source stands in no block now.
  const standing = new Set([...blocksOf(doc).values()].map(sourceOf))
  const removed = context.removed.filter(({ address }) => !standing.has(sources.sourceOf(address)))
  return { broughtBack: context.broughtBack, removed }
}

/**
 * Merges what a writer sent, made against what they read, into the note as it is now. Throws, having changed
 * nothing: `CanvasLineError` when a line of the canvas block cannot be read or names nothing, `BrokenNoteError`
 * when the note's blocks are no tree just now. Throws `RewrittenTooMuch` part of the way through, so the document it
 * was given is then to be thrown away.
 */
export function saveNote(doc: Y.Doc, read: NoteRead, markdown: string, options: WriteOptions): Saved {
  if (markdown === read.markdown) return { broughtBack: [], removed: [] }
  assertSound(doc)
  const before = splitCanvas(read.markdown)
  assertOneCanvas(markdown, before.page, before.canvas !== null)
  const sent = splitCanvas(markdown, before.canvas !== null)
  return change(doc, { read, before, after: sent, addOnly: false, markdown }, options)
}

/** Adds at the end of the page, and to the canvas. Nothing is changed or removed. */
export function appendToNote(doc: Y.Doc, markdown: string, options: WriteOptions): void {
  assertSound(doc)
  // Text added after the block by a writer who meant it for the canvas is no different here from in a body.
  const had = hasCanvas(doc)
  assertOneCanvas(markdown, "", had)
  const sent = splitCanvas(markdown, had)
  const nothing = { page: "", canvas: null }
  change(doc, { read: NOTHING_READ, before: nothing, after: sent, addOnly: true, markdown }, options)
}

/** A first heading that says what the title already says, and holds no address a title would not keep. */
const repeats = (block: Block | undefined, title: string): boolean =>
  block?.kind === "paragraph" && block.type === "h1" && plain(block.text).trim() === title.trim()
    && !block.text.some((run) => run.attributes?.link !== undefined)

/** The blocks without the heading that only says the title: the first, or with `settings` the first under the file's own. */
function untitled(blocks: Block[], title: string, settings: boolean): Block[] {
  const first = settings && blocks[0]?.kind === "code" && blocks[0].language === "yaml" ? 1 : 0
  return repeats(blocks[first], title) ? blocks.filter((_, at) => at !== first) : blocks
}

/** What Markdown from elsewhere than this note needs to become one: what a copy of an agents' note is made with. */
export interface Brought {
  /** The source each picture address is to have, for one that becomes a file of the note. */
  pictures?: ReadonlyMap<string, string>
  /** The canvas block is to stay the code it is, as one that cannot be read does. */
  canvasAsCode?: boolean
  /** The text is a whole file, whose settings may stand above its first heading. */
  wholeFile?: boolean
}

/** Fills an empty document with a new note: a page, its canvas, and what the Markdown says. */
export function writeNote(
  doc: Y.Doc, note: { title: string; markdown: string }, options: WriteOptions & Telling, brought: Brought = {},
): void {
  if (!brought.canvasAsCode) assertOneCanvas(note.markdown, "", false)
  const sent = brought.canvasAsCode ? { page: note.markdown, canvas: null } : splitCanvas(note.markdown)
  const files = Object.fromEntries([...(brought.pictures ?? [])].map(([address, source]) => [address, { source, attachment: false, name: "" }]))
  const read: NoteRead = { ...NOTHING_READ, files }
  const writing = { ...options, picturesOnly: brought.pictures }
  const parsed = parse(sent.page, filesOf(doc, writing, files).parsing)
  const blocks = untitled(parsed, note.title, brought.wholeFile === true && /^---\r?\n/.test(note.markdown))
  // A canvas line that names nothing refuses the note before anything is made of it.
  if (sent.canvas) {
    const context = { tree: new Tree(doc), read } as MergeContext
    const { parsing } = filesOf(doc, writing, files)
    checkCanvas({ context, before: null, after: sent.canvas, parsing, addOnly: true })
  }
  doc.transact(() => {
    ensureRoot(doc, note.title)
    const card = ensurePageNote(doc)
    const nothing = { page: "", canvas: null }
    change(doc, { read, before: nothing, after: sent, addOnly: true, blocks, markdown: note.markdown }, writing)
    // The editor needs a line to type on.
    if (!blocks.length) {
      const line = { kind: "paragraph" as const, type: "text" as const, text: [], children: [] }
      new Tree(doc).push(idOf(makeBlock(doc, line, filesOf(doc, options).sources)), idOf(card))
    }
  }, options.origin)
}
