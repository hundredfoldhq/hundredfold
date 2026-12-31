/** Notes for the tests, and what they ask of one. */
import * as Y from "yjs"
import { type NoteRead, readNote, saveNote, writeNote, type WriteOptions } from "../index.js"

export const options: WriteOptions = { fileAddress: (source) => `/api/human-notes/n1/files/${source}` }

export function note(markdown: string, title = "Plan", client?: number): Y.Doc {
  const doc = new Y.Doc()
  // Yjs picks one at random, and it decides who wins between edits made at once.
  if (client !== undefined) doc.clientID = client
  writeNote(doc, { title, markdown }, options)
  return doc
}

export const read = (doc: Y.Doc): NoteRead => readNote(doc, options)

/** How many updates and transactions `work` made. */
export function counted(doc: Y.Doc, work: () => void): { updates: number; transactions: number } {
  const counts = { updates: 0, transactions: 0 }
  const update = () => counts.updates++
  const transaction = () => counts.transactions++
  doc.on("update", update)
  doc.on("afterTransaction", transaction)
  try {
    work()
  } finally {
    doc.off("update", update)
    doc.off("afterTransaction", transaction)
  }
  return counts
}

export function save(doc: Y.Doc, was: NoteRead, markdown: string): { updates: number; transactions: number } {
  return counted(doc, () => saveNote(doc, was, markdown, options))
}

/** Saves what an agent makes of the text it read, and gives what it reads next. */
export function edit(doc: Y.Doc, change: (markdown: string) => string): string {
  const was = read(doc)
  save(doc, was, change(was.markdown))
  return read(doc).markdown
}

export const words = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}]+|\p{Extended_Pictographic}/gu) ?? []

/** The words of `wanted` that are not in `text` in the same order. */
export function missing(wanted: string, text: string): string[] {
  const found = words(text)
  let at = 0
  return words(wanted).filter((word) => {
    const next = found.indexOf(word, at)
    if (next < 0) return true
    at = next + 1
    return false
  })
}

export type Stored = Y.Map<unknown>

export const stored = (doc: Y.Doc): Y.Map<Stored> => doc.getMap<Stored>("blocks")

/** The block whose own words are these. */
export function blockWith(doc: Y.Doc, content: string, key = "prop:text"): Stored {
  const found = [...stored(doc).values()].find((block) => String(block.get(key) ?? "") === content)
  if (!found) throw new Error(`no block says ${JSON.stringify(content)}`)
  return found
}

export const idOf = (block: Stored): string => block.get("sys:id") as string
export const textIn = (block: Stored, key = "prop:text"): Y.Text => block.get(key) as Y.Text

/** A person's page on the note, holding what they do until it is sent. */
export function person(server: Y.Doc): { doc: Y.Doc; send: () => void } {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
  return {
    doc,
    send() {
      Y.applyUpdate(server, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server)))
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)))
    },
  }
}
