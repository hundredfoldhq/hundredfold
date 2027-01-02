// A note's tab and its address. The tab's id is `note:` and where the note is: an agent's note by its file path, a
// person's by its id. It never holds a title or any of the text, so a stored layout does not either.
import { buildNotesPath, parseNotesLocation } from "./notes-route"

/** An agent's note (a Markdown file of the knowledge folder), or a person's. */
export type NoteRef = { kind: "agent"; path: string } | { kind: "human"; id: string }

const PREFIX = "note:"
const HUMAN_ID = /^[A-Za-z0-9_-]{1,128}$/
const PEOPLE = /^people\/([^/]+)$/
const PEOPLE_ADDRESS = /^\/notes\/people\/([^/]+)$/

export function noteTabId(ref: NoteRef): string {
  return `${PREFIX}${ref.kind === "agent" ? ref.path : `people/${ref.id}`}`
}

/** The note a tab id names; null for any other id, and for one that names nowhere a note can be. */
export function parseNoteTabId(tabId: string): NoteRef | null {
  if (!tabId.startsWith(PREFIX)) return null
  const where = tabId.slice(PREFIX.length)
  const person = PEOPLE.exec(where)
  if (person) return HUMAN_ID.test(person[1]!) ? { kind: "human", id: person[1]! } : null
  return where.startsWith("knowledge/") && where.endsWith(".md") ? { kind: "agent", path: where } : null
}

/**
 * The note an address opens: `/notes/people/<id>`, or a note of the knowledge folder under any list
 * (`/notes/n/…`, `/notes/all/n/…`, `/notes/f/<folder>/n/…`), as links made before notes had tabs name them.
 */
export function noteAt(pathname: string): NoteRef | null {
  if (!pathname.startsWith("/notes/")) return null
  // Read first: the rule for the knowledge folder would put `knowledge/` in front of it.
  const person = PEOPLE_ADDRESS.exec(pathname)
  if (person) return HUMAN_ID.test(person[1]!) ? { kind: "human", id: person[1]! } : null
  const { notePath } = parseNotesLocation(pathname)
  return notePath ? { kind: "agent", path: notePath } : null
}

export function noteHref(ref: NoteRef): string {
  return ref.kind === "human" ? `/notes/people/${ref.id}` : buildNotesPath({ folder: null, notePath: ref.path, listOpen: true })
}

/** What an agents' note is called where all there is of it is its path: its file's name. */
export const agentNoteName = (path: string): string => path.split("/").at(-1)!.replace(/\.md$/, "")

/** A page, a page with a canvas, or a Markdown file: what picks a note's icon (note-icon.ts). */
export type NoteLook = "page" | "canvas" | "markdown"

/** What a note is. `hasCanvas` is a person's note's, once it is known; an agent's note is always a file. */
export function noteLook(ref: NoteRef, hasCanvas = false): NoteLook {
  if (ref.kind === "agent") return "markdown"
  return hasCanvas ? "canvas" : "page"
}
