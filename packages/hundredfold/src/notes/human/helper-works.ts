/**
 * The work code can ask of a note's document, by name, since a function cannot be handed to the helper. A read is given a
 * copy, mended if the tree is broken. A write is given a copy too, and what it writes there goes into the note.
 */
import * as Y from "yjs"
import type { Named } from "./helper-protocol.js"
import { copyContent } from "./live-copy.js"
import type { Written } from "./live-types.js"

export type Read = (copy: Y.Doc, data: unknown) => unknown
export type Write = (copy: Y.Doc, data: unknown) => Written<unknown>

export interface Works {
  reads: Readonly<Record<string, Read>>
  writes: Readonly<Record<string, Write>>
}

export const WORKS: Works = {
  reads: {
    copy: (doc) => {
      const afresh = new Y.Doc()
      copyContent(doc, afresh)
      return Y.encodeStateAsUpdate(afresh)
    },
  },
  writes: {},
}

/** Named work, typed by what it answers with. */
export type NamedRead<T> = Named & { readonly gives?: T }
export type NamedWrite<T> = Named & { readonly gives?: T }

/** The note's content as a new document, with none of its history: the way out for a note that is `worn`. */
export const copyOfNote = (): NamedRead<Uint8Array> => ({ name: "copy" })
