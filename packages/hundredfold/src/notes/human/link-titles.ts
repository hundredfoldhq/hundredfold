/**
 * The links to notes in the Markdown an agent reads and sends (specs/025-notes-canvas/contracts/agent-notes.md). An
 * agent knows a note by its file. A link that shows its note's title is given the title only as far as the chat may
 * have it, and what an agent sends back between its brackets is never written into the note.
 */
import type { Database } from "better-sqlite3"
import { chatHeldFor } from "../../accounts/member-chat-access.js"
import { getUserById } from "../../accounts/users.js"
import { markedNotes, recordNoteMarks } from "../../calendar/privacy/marks.js"
import { Visibility } from "../../calendar/privacy/readable.js"
import { canReadSession } from "../../calendar/privacy/session-access.js"
import { getSession } from "../../sessions/registry.js"
import { chatAccess, mayReadMarked, peopleThereAre } from "./access.js"
import { NOTE_MARK, noteFile, personNoteAt } from "./markdown/addresses.js"
import { noteLinks, rewriteNoteLinks, type NoteLink } from "./markdown/note-links.js"
import { destination } from "./markdown/write-inline.js"

/** What is said of a note the chat may not read, and of one whose title it is not given. */
export const PRIVATE_NOTE = "Private note"
export const LINKED_NOTE = "Linked note"

const label = (title: string): string => title.replace(/[\\`[\]<|]/g, "\\$&")

const chipAs = (title: string, address: string): string => `[${label(title)}](${destination(noteFile(address))} "${NOTE_MARK}")`

const titleOf = (db: Database, noteId: string): string =>
  (db.prepare("SELECT title FROM human_notes WHERE id = ?").pluck().get(noteId) as string | undefined) ?? ""

/**
 * Who opens the chat now, asked of the checks that let them: an owner every chat they may read, a member only a chat
 * of their own. Answers whether each of them may read a note, and so whether a mark with it would shut none of them out.
 */
function closingNobody(db: Database, sessionId: string): (noteId: string) => boolean {
  let openers: string[][] | undefined
  const session = getSession(sessionId) ?? { id: sessionId }
  const opens = (): string[][] => peopleThereAre(db).filter(({ userId, slots }) => {
    if (userId !== undefined && getUserById(db, userId)?.instanceRole !== "owner" && !chatHeldFor(db, userId, sessionId)) return false
    return canReadSession(new Visibility(db, { kind: "person", slots }), session)
  }).map(({ slots }) => slots)
  return (noteId) => (openers ??= opens()).every((slots) => mayReadMarked(db, { kind: "person", slots }, noteId))
}

/** The words a link that shows a note's title is given to one chat, and whether they are the title. */
function wordsFor(db: Database, sessionId: string): (noteId: string) => { words: string; titled: boolean } {
  const carried = new Set(markedNotes(db, [sessionId]))
  const closesNobody = closingNobody(db, sessionId)
  return (noteId) => {
    if (chatAccess(db, sessionId, noteId).access === "none") return { words: PRIVATE_NOTE, titled: false }
    const title = carried.has(noteId) || closesNobody(noteId) ? titleOf(db, noteId) : ""
    return title ? { words: title, titled: true } : { words: LINKED_NOTE, titled: false }
  }
}

/**
 * A note's text as one chat is given it. The chat is marked with every note whose title is in it, so this is called in
 * the transaction that marks it with the note itself, and after that mark: who opens the chat is asked as it then is.
 */
export function linksGiven(db: Database, sessionId: string, markdown: string): string {
  const titled = new Set<string>()
  const known = new Map<string, { words: string; titled: boolean }>()
  let ask: ReturnType<typeof wordsFor> | undefined
  const given = rewriteNoteLinks(markdown, (link) => {
    const noteId = personNoteAt(link.address)
    // Only a link that shows a title is given one: words somebody wrote are theirs, and stay.
    if (noteId === undefined || link.title !== NOTE_MARK) {
      const file = noteFile(link.address)
      return link.title === null ? `[${link.label}](${destination(file)})` : undefined
    }
    let said = known.get(noteId)
    if (!said) known.set(noteId, (said = (ask ??= wordsFor(db, sessionId))(noteId)))
    if (said.titled) titled.add(noteId)
    return chipAs(said.words, link.address)
  })
  recordNoteMarks(db, sessionId, [...titled])
  return given
}

const key = (link: NoteLink): string => JSON.stringify([link.address, link.words])

/**
 * What an agent sent, as the note is to read it: the words of a link that shows a title are dropped, and so are words
 * the gateway itself gave, or the title of a note the chat already carries. A link that stands in what the chat read
 * is left with the words it has, so that a line sent back unchanged changes nothing.
 */
export function linksSent(db: Database, sessionId: string, sent: string, was = ""): string {
  const held = new Set(noteLinks(was).map(key))
  let carried: Set<string> | undefined
  const gateways = (noteId: string, words: string): boolean => words === PRIVATE_NOTE || words === LINKED_NOTE
    || ((carried ??= new Set(markedNotes(db, [sessionId]))).has(noteId) && words === titleOf(db, noteId))
  return rewriteNoteLinks(sent, (link) => {
    const noteId = personNoteAt(link.address)
    const chip = `[](${destination(link.address)} "${NOTE_MARK}")`
    if (noteId !== undefined) {
      if (link.title === NOTE_MARK) return chip
      if (link.title === null && (link.words === "" || (!held.has(key(link)) && gateways(noteId, link.words)))) return chip
    }
    return link.title === null ? `[${link.label}](${destination(link.address)})` : undefined
  })
}
