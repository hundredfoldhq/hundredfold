/**
 * The work code can ask of a note's document, by name, since a function cannot be handed to the helper. A read is given a
 * copy, mended if the tree is broken. A write is given a copy too, and what it writes there goes into the note.
 */
import * as Y from "yjs"
import { APP_BLOCK, isAppSize } from "../../shared/gateway-events.js"
import { BLOCKS_TOO_DEEP } from "./block-depth.js"
import type { Named } from "./helper-protocol.js"
import { fileSources } from "./file-sources.js"
import { copyContent } from "./live-copy.js"
import type { Written } from "./live-types.js"
import { blocksOf, cardNotes, childrenOf, flavourOf, hasBlocksNotShown, idOf, pageNotes, rootOf, surfaceOf, type YBlock } from "./markdown/note.js"
import { exportNote, type Exported, type ExportFile } from "./markdown/export.js"
import { appendToNote, CanvasLineError, saveNote, writeNote, type Saved } from "./markdown/index.js"
import { agentText, exportText, sentText, type UntitledText } from "./markdown/agent-text.js"
import { APP_HEIGHT, ensureRoot } from "./markdown/build.js"
import { readNote, type NoteRead } from "./markdown/read.js"
import { canvasApps, elementsOf } from "./markdown/surface.js"
import { findBreaks, repairTree, tooDeep } from "./repair.js"

export type Read = (copy: Y.Doc, data: unknown) => unknown
export type Write = (copy: Y.Doc, data: unknown) => Written<unknown>

export interface Works {
  reads: Readonly<Record<string, Read>>
  writes: Readonly<Record<string, Write>>
}

/** Where a page reads a picture or file of a note (file-routes.ts). */
const filesOf = (noteId: string) => ({
  fileAddress: (source: string) => `/api/human-notes/${noteId}/files/${encodeURIComponent(source)}`,
})

/** Puts the title in the text the note has for it, which pages that are typing in it keep. */
function retitle(doc: Y.Doc, title: string): void {
  const page = ensureRoot(doc, title)
  const held = page.get("prop:title")
  if (!(held instanceof Y.Text)) return void page.set("prop:title", new Y.Text(title))
  if (held.toString() === title) return
  doc.transact(() => {
    held.delete(0, held.length)
    held.insert(0, title)
  })
}

/**
 * A read with the title the document has, so that title and text are of one moment. The row a list shows of a note can be
 * behind its document. `text` is the note's Markdown as an agent is given it.
 */
export type AgentRead = NoteRead & { title: string; text: UntitledText }

const titleIn = (doc: Y.Doc): string => String(rootOf(doc)?.get("prop:title") ?? "")

function agentRead(doc: Y.Doc, noteId: string): AgentRead {
  const read = readNote(doc, filesOf(noteId))
  return { ...read, title: titleIn(doc), text: agentText(read.markdown) }
}

export interface AppBox {
  /** 0 is as wide as the note. */
  width: number
  height: number
}

/** A note's text for its first draw, with the size of each app on the page, in the order of their blocks in the text. */
export interface DrawnNote {
  markdown: string
  apps: AppBox[]
}

const appBox = (block: YBlock): AppBox => {
  const [width, height] = [block.get("prop:width"), block.get("prop:height")]
  return { width: isAppSize(width) ? width : 0, height: isAppSize(height) ? height : APP_HEIGHT }
}

function drawnNote(doc: Y.Doc, noteId: string): DrawnNote {
  const { markdown, page } = readNote(doc, filesOf(noteId))
  // By line number, which an object keeps in order: what is in the text, and on the page.
  const blocks = Object.values(page).map((id) => blocksOf(doc).get(id)!)
  return { markdown, apps: blocks.filter((block) => flavourOf(block) === APP_BLOCK).map(appBox) }
}

/** A kept version as somebody looks at it: its title and text, and what of it the text does not show. */
export interface DrawnVersion extends DrawnNote {
  title: string
  /** There is something on its canvas: any words are in the text, and the layout is nowhere in it. */
  canvas: boolean
  /** It holds a block of a kind the text cannot show as it is. */
  omitted: boolean
}

const onCanvas = (doc: Y.Doc): boolean => {
  const surface = surfaceOf(doc)
  return cardNotes(doc).length > 0 || (elementsOf(doc)?.size ?? 0) > 0 || (!!surface && childrenOf(doc, surface).length > 0)
}

/**
 * Whether a block straight on the canvas is one the canvas part of the text does not show whole: any but a frame, which
 * is its title there, and an app it has a line for. `shown` names any other kinds the reader shows for itself.
 */
function hasBesideCards(doc: Y.Doc, shown: readonly string[] = []): boolean {
  const surface = surfaceOf(doc)
  const apps = new Set(canvasApps(doc).map((app) => app.id))
  const whole = new Set(["affine:frame", ...shown])
  return !!surface && childrenOf(doc, surface).some((block) => !whole.has(flavourOf(block)) && !apps.has(idOf(block)))
}

/** Whether the page or a card holds a block the text cannot show as it is. */
const hasUnshown = (doc: Y.Doc, files: ReturnType<typeof filesOf>): boolean =>
  [...pageNotes(doc), ...cardNotes(doc)].some((note) => hasBlocksNotShown(doc, note, files))

/** `doc` is the version's own, so that a tree broken as it was kept is mended in it. */
export function drawnVersion(doc: Y.Doc, noteId: string): DrawnVersion {
  if (findBreaks(doc).length) repairTree(doc)
  const files = filesOf(noteId)
  const drawn = drawnNote(doc, noteId)
  const omitted = hasBesideCards(doc) || hasUnshown(doc, files)
  return { ...drawn, title: titleIn(doc), canvas: onCanvas(doc), omitted }
}

/** A note's export as the helper makes it: the words of its links that show a title are still to be put in. */
export type ExportRead = { text: UntitledText; files: Exported["files"] }

/** What an agent's save asks for: new text made against what was read, or text to add, or a new title. */
export interface AgentSave {
  noteId: string
  read: NoteRead
  title?: string
  /** The title the chat was given, which `title` changes. */
  titleWas?: string
  body?: string
  append?: string
  /** The titles words linked to a note may be taken for (`sentText`). */
  titles?: Record<string, string>
}

/** What came of an agent's save or its new note: the note as it then is, or why nothing was made of it. */
export type AgentStarted = ({ read: AgentRead } & Saved) | { line: string }
/** As a new note's, or a save refused because somebody has renamed the note since it was read. */
export type AgentWrote = AgentStarted | { renamed: true }

/** A line of a `canvas` block that cannot be read refuses the whole save, and is found before anything is changed. */
function unlessALineIsWrong(doc: Y.Doc, noteId: string, work: () => Saved): Written<AgentStarted> {
  const deep = tooDeep(doc)
  try {
    const saved = work()
    // Thrown, so that it leaves the work and the copy it wrote is dropped.
    if (tooDeep(doc) > deep) throw new Error(BLOCKS_TOO_DEEP)
    return { result: { ...saved, read: agentRead(doc, noteId) } }
  } catch (error) {
    if (error instanceof CanvasLineError) return { result: { line: error.message } }
    throw error
  }
}

const NOTHING_SAVED: Saved = { broughtBack: [], removed: [] }

function agentSave(doc: Y.Doc, { noteId, read, title, titleWas, body, append, titles = {} }: AgentSave): Written<AgentWrote> {
  // A new title over one somebody has changed since would lose theirs: asked before anything is written.
  if (title !== undefined && titleIn(doc) !== titleWas && titleIn(doc) !== title) return { result: { renamed: true } }
  const files = filesOf(noteId)
  // A save that rewrites too much throws part of the way through. It is left to leave the work: only then is the copy the
  // work writes dropped, with what was half written.
  return unlessALineIsWrong(doc, noteId, () => {
    const saved = body === undefined ? NOTHING_SAVED : saveNote(doc, read, sentText(body, read.markdown, titles), files)
    if (append !== undefined) appendToNote(doc, sentText(append, "", titles), files)
    if (title !== undefined) retitle(doc, title)
    return saved
  })
}

/** A new note of an agent's. */
interface AgentStart {
  noteId: string
  title: string
  markdown: string
  titles: Record<string, string>
}

function agentStart(doc: Y.Doc, { noteId, title, markdown, titles }: AgentStart): Written<AgentStarted> {
  return unlessALineIsWrong(doc, noteId, () => {
    writeNote(doc, { title, markdown: sentText(markdown, "", titles) }, filesOf(noteId))
    return NOTHING_SAVED
  })
}

export const WORKS: Works = {
  reads: {
    copy: (doc): NoteContent => {
      const afresh = new Y.Doc()
      copyContent(doc, afresh)
      return { state: Y.encodeStateAsUpdate(afresh), files: fileSources(afresh) }
    },
    markdown: (doc, noteId) => drawnNote(doc, noteId as string),
    export: (doc, data) => {
      const { noteId, files, names } = data as { noteId: string; files: ExportFile[]; names: Record<string, string> }
      const addresses = filesOf(noteId)
      // A picture or file straight on the canvas is linked under it, so that one is not left out.
      const omitted = hasBesideCards(doc, ["affine:image", "affine:attachment"]) || hasUnshown(doc, addresses)
      const { markdown, files: placed } = exportNote(doc, titleIn(doc), files, addresses, { names, canvas: onCanvas(doc), omitted })
      return { text: exportText(markdown), files: placed } satisfies ExportRead
    },
    agentRead: (doc, noteId) => agentRead(doc, noteId as string),
  },
  writes: {
    agentSave: (doc, data) => agentSave(doc, data as AgentSave),
    agentStart: (doc, data) => agentStart(doc, data as AgentStart),
    /** A new note: its page, its canvas and a line to type on. */
    start: (doc, data) => {
      const { noteId, title } = data as { noteId: string; title: string }
      writeNote(doc, { title, markdown: "" }, filesOf(noteId))
      return { result: undefined }
    },
    title: (doc, title) => {
      retitle(doc, title as string)
      return { result: undefined }
    },
    /** A note that holds nothing yet is given what `copyOfNote` read of another. */
    fill: (doc, state) => {
      Y.applyUpdate(doc, state as Uint8Array)
      return { result: undefined }
    },
  },
}

/** Named work, typed by what it answers with. */
export type NamedRead<T> = Named & { readonly gives?: T }
export type NamedWrite<T> = Named & { readonly gives?: T }

export interface NoteContent {
  /** A new document with none of the note's history, encoded. */
  state: Uint8Array
  /** The pictures and files it names. */
  files: string[]
}

/** What a note holds now, and nothing of what it has held: what a copy of it starts with, the way out for a note that is `worn`. */
export const copyOfNote = (): NamedRead<NoteContent> => ({ name: "copy" })
/** The note as Markdown, as it is first drawn. */
export const markdownOfNote = (noteId: string): NamedRead<DrawnNote> => ({ name: "markdown", data: noteId })
/** The note as the Markdown of its export, given the files its folder holds whole and the names of all it has had. */
export const exportOfNote = (noteId: string, files: ExportFile[], names: Record<string, string>): NamedRead<ExportRead> =>
  ({ name: "export", data: { noteId, files, names } })
export const agentReadOfNote = (noteId: string): NamedRead<AgentRead> => ({ name: "agentRead", data: noteId })
export const agentSaveOfNote = (save: AgentSave): NamedWrite<AgentWrote> => ({ name: "agentSave", data: save })
export const agentStartOfNote = (
  noteId: string, title: string, markdown: string, titles: Record<string, string> = {},
): NamedWrite<AgentStarted> => ({ name: "agentStart", data: { noteId, title, markdown, titles } })
export const startOfNote = (noteId: string, title: string): NamedWrite<undefined> => ({ name: "start", data: { noteId, title } })
export const titleOfNote = (title: string): NamedWrite<undefined> => ({ name: "title", data: title })
export const contentOfNote = (state: Uint8Array): NamedWrite<undefined> => ({ name: "fill", data: state })
