/**
 * The work code can ask of a note's document, by name, since a function cannot be handed to the helper. A read is given a
 * copy, mended if the tree is broken. A write is given a copy too, and what it writes there goes into the note.
 */
import * as Y from "yjs"
import type { Named } from "./helper-protocol.js"
import { copyContent } from "./live-copy.js"
import type { Written } from "./live-types.js"
import { writeNote } from "./markdown/index.js"
import { ensureRoot } from "./markdown/build.js"
import { readNote } from "./markdown/read.js"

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

export const WORKS: Works = {
  reads: {
    copy: (doc) => {
      const afresh = new Y.Doc()
      copyContent(doc, afresh)
      return Y.encodeStateAsUpdate(afresh)
    },
    markdown: (doc, noteId) => readNote(doc, filesOf(noteId as string)).markdown,
  },
  writes: {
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
  },
}

/** Named work, typed by what it answers with. */
export type NamedRead<T> = Named & { readonly gives?: T }
export type NamedWrite<T> = Named & { readonly gives?: T }

/** The note's content as a new document, with none of its history: the way out for a note that is `worn`. */
export const copyOfNote = (): NamedRead<Uint8Array> => ({ name: "copy" })
/** The note as Markdown, as it is first drawn. */
export const markdownOfNote = (noteId: string): NamedRead<string> => ({ name: "markdown", data: noteId })
export const startOfNote = (noteId: string, title: string): NamedWrite<undefined> => ({ name: "start", data: { noteId, title } })
export const titleOfNote = (title: string): NamedWrite<undefined> => ({ name: "title", data: title })
