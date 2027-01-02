/**
 * The gateway's part of the links to notes in an agent's Markdown (specs/025-notes-canvas/contracts/agent-notes.md):
 * which titles a chat is given. An agent knows a note by its file, and a link that shows its note's title is given the
 * title only as far as the chat may have it. The reading of the Markdown is the notes helper's (`markdown/agent-text.ts`).
 */
import type { Database } from "better-sqlite3"
import { chatHeldFor } from "../../accounts/member-chat-access.js"
import { getUserById } from "../../accounts/users.js"
import { markedNotes, recordNoteMarks } from "../../calendar/privacy/marks.js"
import { Visibility } from "../../calendar/privacy/readable.js"
import { canReadSession } from "../../calendar/privacy/session-access.js"
import { getSession } from "../../sessions/registry.js"
import { chatAccessTo, mayReadMarked, peopleThereAre } from "./access.js"
import { linkAddress, noteFile, personNoteAt } from "./markdown/addresses.js"
import { chipAs, LINKED_NOTE, PRIVATE_NOTE, type AgentText } from "./markdown/agent-text.js"
import { escapeLine } from "./markdown/canvas.js"

/** How many notes' titles one text is given: each is asked about, and marks the chat. */
export const TITLES_AT_MOST = 200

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

interface Said { words: string; titled: boolean }

/** The words a link that shows a note's title is given to one chat, and whether they are the title. */
function wordsFor(db: Database, sessionId: string): (noteId: string) => Said {
  const carried = new Set(markedNotes(db, [sessionId]))
  const access = chatAccessTo(db, sessionId)
  const closesNobody = closingNobody(db, sessionId)
  return (noteId) => {
    if (access(noteId).access === "none") return { words: PRIVATE_NOTE, titled: false }
    const title = carried.has(noteId) || closesNobody(noteId) ? titleOf(db, noteId) : ""
    return title ? { words: title, titled: true } : { words: LINKED_NOTE, titled: false }
  }
}

/**
 * A note's text as one chat is given it. The chat is marked with every note whose title is in it, so this is called in
 * the transaction that marks it with the note itself, and after that mark: who opens the chat is asked as it then is.
 */
export function linksGiven(db: Database, sessionId: string, { parts, chips }: AgentText): string {
  const titled = new Set<string>()
  const known = new Map<string, Said>()
  let ask: ReturnType<typeof wordsFor> | undefined
  const said = (noteId: string): Said => {
    let found = known.get(noteId)
    if (found) return found
    // Past the bound nothing is asked about a note, and so nothing is said of it but that it is linked.
    if (known.size >= TITLES_AT_MOST) return { words: LINKED_NOTE, titled: false }
    known.set(noteId, (found = (ask ??= wordsFor(db, sessionId))(noteId)))
    return found
  }
  const after = chips.map(({ address, inCard }, at) => {
    const noteId = personNoteAt(address)!
    const { words, titled: isTitle } = said(noteId)
    if (isTitle) titled.add(noteId)
    const chip = chipAs(words, address)
    return (inCard ? escapeLine(chip) : chip) + parts[at + 1]!
  })
  recordNoteMarks(db, sessionId, [...titled])
  return parts[0]! + after.join("")
}

const NAMED = /people\/([A-Za-z0-9_-]{16})/g

/**
 * The titles that words a chat sends back may be taken for: of the notes named in what it sends, that it carries and
 * may read now. A chat that may no longer read a note learns nothing of its title from how its words are taken.
 */
export function titlesHeld(db: Database, sessionId: string, sent: ReadonlyArray<string | undefined>): Record<string, string> {
  const named = new Set(sent.flatMap((text) => Array.from((text ?? "").matchAll(NAMED), (found) => found[1]!)))
  if (!named.size) return {}
  const access = chatAccessTo(db, sessionId)
  const held = markedNotes(db, [sessionId]).filter((noteId) => named.has(noteId) && access(noteId).access !== "none")
  return Object.fromEntries(held.map((noteId) => [noteId, titleOf(db, noteId)]))
}

/** The end of a link in Markdown, however its address is written, with the mark of one that shows a title. */
const LINK_END = /\]\((<[^<>\n]*>|[^()<>\s]*)( "note")?\)/g
/** The words of a link that shows a title. It starts at no escaped bracket, so that it is found in one pass. */
const MARKED_WORDS = /(?<!\\)\[(?:\\.|[^[\]\\\n])*\](\([^()\n]* "note"\))/g

const oneForm = (_: string, written: string, mark = ""): string => {
  const address = written.startsWith("<") ? written.slice(1, -1) : written
  return `](${noteFile(linkAddress(address) ?? address)}${mark})`
}

/**
 * A text with each way of writing a link to a note made one, and no words where a title would be, for counting what a
 * save adds: an agent is given a note's file and a title where the note holds its address and no words, and a line sent
 * back as it was given is not new. No Markdown is read here.
 */
export const comparable = (markdown: string): string => markdown.replace(LINK_END, oneForm).replace(MARKED_WORDS, "[]$1")
