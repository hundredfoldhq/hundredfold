/** A database with notes in it, and pages that edit them as the editor's documents are shaped. */
import type { Database } from "better-sqlite3"
import * as Y from "yjs"
import type { Applied, Author, Listener, LiveNote, NamedRead } from "../live.js"
import { reading } from "./in-process.js"

export const PERSON: Author = { person: "user:1" }
export const AGENT: Author = { agent: "scribe", sessionId: "session-1" }

let made = 0

/** For `may`. */
export const yes = (): boolean => true

/** A note's row, with no document yet. */
export function addNoteRow(db: Database, title = ""): string {
  const id = `note${String(++made).padStart(12, "0")}`
  const at = new Date().toISOString()
  db.prepare(`INSERT INTO human_notes (id, owner, title, folder, open_to_company, locked, created_at, updated_at, updated_by)
    VALUES (?, '@operator', ?, '', 1, 0, ?, ?, '@operator')`).run(id, title, at, at)
  return id
}

export type YBlock = Y.Map<unknown>

export const blocks = (doc: Y.Doc): Y.Map<YBlock> => doc.getMap("blocks")

export function addBlock(doc: Y.Doc, id: string, flavour: string, parent?: string, props: Record<string, unknown> = {}): YBlock {
  const block: YBlock = new Y.Map()
  block.set("sys:id", id)
  block.set("sys:flavour", flavour)
  block.set("sys:children", new Y.Array<string>())
  for (const [key, value] of Object.entries(props)) block.set(key, value)
  doc.transact(() => {
    blocks(doc).set(id, block)
    if (parent !== undefined) children(doc, parent).push([id])
  })
  return block
}

export const children = (doc: Y.Doc, id: string): Y.Array<string> =>
  blocks(doc).get(id)!.get("sys:children") as Y.Array<string>

export const textOf = (doc: Y.Doc, id: string): Y.Text => blocks(doc).get(id)!.get("prop:text") as Y.Text

export const addParagraph = (doc: Y.Doc, id: string, words: string, parent = "note"): void =>
  void addBlock(doc, id, "affine:paragraph", parent, { "prop:text": new Y.Text(words) })

/** A page with its canvas, one card and one empty paragraph, as the editor makes a note. */
export function writeStart(doc: Y.Doc, title = "A note"): void {
  doc.transact(() => {
    addBlock(doc, "page", "affine:page", undefined, { "prop:title": new Y.Text(title) })
    const elements = new Y.Map<unknown>([["type", "$blocksuite:internal:native$"], ["value", new Y.Map()]])
    addBlock(doc, "surface", "affine:surface", "page", { "prop:elements": elements })
    addBlock(doc, "note", "affine:note", "page")
    addParagraph(doc, "first", "")
  })
}

export const elements = (doc: Y.Doc): Y.Map<Y.Map<unknown>> =>
  (blocks(doc).get("surface")!.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>

/** A page's copy of a note, which keeps the updates it makes until they are sent. */
export class Page {
  doc = new Y.Doc()
  held: Uint8Array[] = []
  /** Stands for its connection: a new one each time the page loads. */
  connection: Listener = {}

  private constructor(readonly by: Author) {}

  static async open(note: LiveNote, by: Author = PERSON): Promise<Page> {
    const page = new Page(by)
    await page.open(note)
    return page
  }

  async open(note: LiveNote): Promise<void> {
    this.connection = {}
    this.doc = new Y.Doc()
    this.held = []
    Y.applyUpdate(this.doc, await diff(note), "gateway")
    blocks(this.doc)
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "gateway") this.held.push(update)
    })
  }

  /** What `edit` makes, as the updates a page would send. */
  make(edit: (doc: Y.Doc) => void): Uint8Array[] {
    edit(this.doc)
    return this.held.splice(0)
  }

  /** Sent one behind another, without waiting for the answers in between, as a connection does. */
  send(note: LiveNote, edit: (doc: Y.Doc) => void): Promise<Applied[]> {
    return Promise.all(this.make(edit).map((update) => note.apply(update, this.by, { oneAction: true, from: this.connection })))
  }

  receive(update: Uint8Array): void {
    Y.applyUpdate(this.doc, update, "gateway")
  }
}

/** The whole document as plain data, for comparing. */
export const plain = (doc: Y.Doc): unknown => doc.getMap("blocks").toJSON()

export async function diff(note: LiveNote, stateVector?: Uint8Array): Promise<Uint8Array> {
  const answer = await note.diff(PERSON, yes, stateVector)
  if ("refused" in answer) throw new Error(`Refused: ${answer.refused}`)
  return answer.update
}

export async function stateVector(note: LiveNote): Promise<Uint8Array> {
  const answer = await note.stateVector(PERSON)
  if ("refused" in answer) throw new Error(`Refused: ${answer.refused}`)
  return answer.stateVector
}

export async function read<T>(note: LiveNote, work: (copy: Y.Doc) => T): Promise<T> {
  const answer = await note.read(PERSON, reading(work) as NamedRead<T>, yes)
  if ("refused" in answer) throw new Error(`Refused: ${answer.refused}`)
  return answer.result
}

export const loaded = async (note: LiveNote): Promise<Y.Doc> => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, await diff(note))
  blocks(doc)
  return doc
}

/** The document as the database holds it now. */
export function onDisk(db: Database, noteId: string): Y.Doc {
  const doc = new Y.Doc()
  const state = db.prepare("SELECT state FROM human_note_docs WHERE note_id = ?").pluck().all(noteId) as Buffer[]
  const log = db.prepare("SELECT data FROM human_note_updates WHERE note_id = ? ORDER BY seq").pluck().all(noteId) as Buffer[]
  for (const part of [...state, ...log]) Y.applyUpdate(doc, part)
  blocks(doc)
  return doc
}

/** Each character of `text` with its marks, read off the items: the library's own delta drops a mark named `__proto__`. */
export function marksIn(text: Y.Text): string[] {
  const marks = new Map<string, unknown>()
  const found: string[] = []
  for (let item = text._start; item; item = item.right) {
    const { content } = item
    if (item.deleted) continue
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) marks.delete(content.key)
      else marks.set(content.key, content.value)
    }
    if (!(content instanceof Y.ContentString)) continue
    const on = [...marks].map(([key, value]) => `${key}=${JSON.stringify(value)}`).sort().join()
    found.push(...[...content.str].map((char) => (on ? `${char}[${on}]` : char)))
  }
  return found
}
