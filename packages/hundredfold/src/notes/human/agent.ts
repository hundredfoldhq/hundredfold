/**
 * The agents' way to people's notes (specs/025-notes-canvas/contracts/agent-notes.md). The routes the note tools and
 * `search_knowledge` call hand over here what names a person's note: a `people:` search or folder, or a `people/<id>.md`
 * address. Who may do what is `access.ts`'s to say, and it is asked again in the turn that marks the chat and answers.
 *
 * A chat is marked with a note before any of the note leaves the gateway (FR-032), and the reply carries the notice.
 */
import type { Database } from "better-sqlite3"
import type { ServerResponse } from "node:http"
import { noteNotice } from "../../calendar/privacy/notice.js"
import { recordNoteMarks } from "../../calendar/privacy/marks.js"
import { personalSlots } from "../../calendar/privacy/personal-employees.js"
import { json } from "../../gateway/route-helpers.js"
import { KNOWLEDGE_SEARCH_LIMIT, KNOWLEDGE_SNIPPET_CHAR_CAP } from "../store.js"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { chatAccess, chatActsFor, reachableNotes, UNNAMED_AGENT } from "./access.js"
import { countSave, heldRead, keepRead, noteSaves, saveOf, type HeldRead } from "./agent-reads.js"
import { tellNoteChanged } from "./events.js"
import {
  agentReadOfNote, agentSaveOfNote, agentStartOfNote, type AgentWrote, type LiveNote, type LiveNotes, type Refusal,
} from "./live.js"
import type { NoteRead } from "./markdown/index.js"
import { addNote, dropNewNote, listedNotes } from "./note-rows.js"

/** What `list_notes` and `search_knowledge` say of people's notes whenever they are not asked for them. It never changes. */
export const PEOPLE_HINT = `People's own notes are left out. Start the query with "people:" to list the ones you may read.`
/** The folder `create_note` is given to make a person's note, and what a query for them starts with. */
export const PEOPLE = "people:"

const NOBODY = "This chat acts for nobody, so it cannot make a person's note. Every owner and agent can read an agent note."
const TITLE_MAX = 240
const ADDRESS = /^people\/([A-Za-z0-9_-]{16})\.md$/

const pathOf = (noteId: string): string => `people/${noteId}.md`

/** The words after `people:`, or nothing for a query that does not ask for people's notes. */
export function peopleWords(query: string | null | undefined): string | undefined {
  const asked = query?.trim()
  return asked?.startsWith(PEOPLE) ? asked.slice(PEOPLE.length).trim() : undefined
}

export const isPeoplePath = (path: unknown): path is string => typeof path === "string" && path.startsWith("people/")

/** The chat that is asking, and what it takes to answer it. */
export interface AgentNotes {
  db: Database
  notes: () => LiveNotes
  emit: GatewayEmit
  sessionId: string
  operatorName: string
}

const employeeOf = ({ db, sessionId }: AgentNotes): string | null =>
  (db.prepare("SELECT employee FROM sessions WHERE id = ?").pluck().get(sessionId) as string | null | undefined) || null

const author = (at: AgentNotes) => ({ agent: employeeOf(at), sessionId: at.sessionId })

const accessTo = (at: AgentNotes, noteId: string) => chatAccess(at.db, at.sessionId, noteId)

async function holding<T>(at: AgentNotes, noteId: string, work: (note: LiveNote) => Promise<T>): Promise<T> {
  const note = at.notes().open(noteId)
  try {
    return await work(note)
  } finally {
    note.release()
  }
}

/* ── Refusals ───────────────────────────────────────────────────────────────── */

/** In the words a missing agent note gets, so that a note the chat may not read answers as one that is not there. */
const missing = (res: ServerResponse, path: string): void => json(res, { error: `no such note: ${path}` }, 404)

const REFUSED: Partial<Record<Refusal, [number, string]>> = {
  large: [413, "This would make the note larger than a note may be"],
  spent: [429, "Too much has been asked of this note in the last minute. Try again shortly."],
  worn: [409, "This note can take no more writers"],
  closed: [422, "This note cannot be opened just now"],
}

function refused(res: ServerResponse, path: string, why: Refusal): void {
  if (why === "denied" || why === "gone") return missing(res, path)
  const [status, error] = REFUSED[why] ?? [503, "The note could not be reached just now. Try again."]
  json(res, { error }, status)
}

const READ_ONLY = {
  locked: "its owner has locked this note",
  stopped: "you have been stopped in this note, so you cannot change it",
  other: "you may read this note, not change it",
} as const

/** Whether the chat may change the note now. Answers with the refusal otherwise. */
function mayChange(res: ServerResponse, at: AgentNotes, noteId: string, path: string): boolean {
  const { access, why } = accessTo(at, noteId)
  if (access === "none") missing(res, path)
  else if (access === "read") json(res, { error: READ_ONLY[why ?? "other"] }, 403)
  else return true
  return false
}

/* ── Giving a note ──────────────────────────────────────────────────────────── */

interface Given {
  read: NoteRead
  /** What else the reply says. */
  extra?: object
  status?: number
}

/**
 * Answers with the note as `read` says it is. In one turn: access is asked once more, the chat is marked, and the record its
 * next save is compared with is kept. A mark that cannot be written leaves nothing said.
 */
function give(res: ServerResponse, at: AgentNotes, noteId: string, { read, extra = {}, status = 200 }: Given): void {
  if (accessTo(at, noteId).access === "none") return missing(res, pathOf(noteId))
  at.db.transaction(() => {
    recordNoteMarks(at.db, at.sessionId, [noteId])
    keepRead(at.db, noteId, read)
  }).immediate()
  const row = at.db.prepare("SELECT title, updated_at AS updatedAt, locked FROM human_notes WHERE id = ?").get(noteId) as
    { title: string; updatedAt: string; locked: number }
  const note = {
    path: pathOf(noteId), title: row.title, body: read.markdown, revision: read.revision, updatedAt: row.updatedAt,
    ...(row.locked ? { locked: true } : {}),
  }
  json(res, { ...noteNotice(), note, ...extra }, status)
}

export async function readForAgent(res: ServerResponse, at: AgentNotes, path: string): Promise<void> {
  const noteId = ADDRESS.exec(path)?.[1] ?? ""
  const may = (): boolean => accessTo(at, noteId).access !== "none"
  if (!may()) return missing(res, path)
  const read = await holding(at, noteId, (note) => note.read(author(at), agentReadOfNote(noteId), may))
  if ("refused" in read) return refused(res, path, read.refused)
  give(res, at, noteId, { read: read.result })
}

/* ── Finding ────────────────────────────────────────────────────────────────── */

/** The words as the index is asked for them, each the start of a word: all for none, and null where none of them is a word. */
function asked(words: string): string | null | undefined {
  if (!words) return undefined
  const terms = words.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word))
  return terms.length ? terms.map((term) => `"${term.replace(/"/g, '""')}"*`).join(" ") : null
}

const readable = (at: AgentNotes) =>
  reachableNotes(at.db, { kind: "session", sessionId: at.sessionId, employee: employeeOf(at) })

/** Marks the chat with the notes it is about to be given, and answers with the notice they carry. */
function marked(at: AgentNotes, noteIds: readonly string[]): object {
  if (noteIds.length === 0) return {}
  recordNoteMarks(at.db, at.sessionId, noteIds)
  return noteNotice()
}

export function listForAgent(res: ServerResponse, at: AgentNotes, words: string): void {
  const match = asked(words)
  let reached = readable(at)
  if (match !== undefined) {
    const found = new Set(match === null ? [] : at.db.prepare(`SELECT n.id FROM human_notes_fts JOIN human_notes n
      ON n.num = human_notes_fts.rowid WHERE human_notes_fts MATCH ? AND n.id IN (SELECT value FROM json_each(?))`)
      .pluck().all(match, JSON.stringify(reached.map((one) => one.id))) as string[])
    reached = reached.filter((one) => found.has(one.id))
  }
  const rows = listedNotes(at.db, reached, at.operatorName)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  const notice = marked(at, rows.map((row) => row.id))
  const notes = rows.map(({ id, title, updatedAt, preview, locked }) =>
    ({ path: pathOf(id), title, updatedAt, preview, ...(locked ? { locked } : {}) }))
  json(res, { ...notice, notes, folders: [] })
}

const WORDS_SHOWN = 12

interface Found { id: string; title: string; body: string | null; snippet: string | null }

/** The notes among these that the words are in, the best first, or the newest where there are no words. */
function searched({ db }: AgentNotes, ids: readonly string[], match: string | null | undefined): Found[] {
  const among = JSON.stringify(ids)
  if (match === null) return []
  if (match === undefined) {
    return db.prepare(`SELECT n.id, n.title, f.body, NULL AS snippet FROM human_notes n LEFT JOIN human_notes_fts f
      ON f.rowid = n.num WHERE n.id IN (SELECT value FROM json_each(?)) ORDER BY n.updated_at DESC, n.id LIMIT ?`)
      .all(among, KNOWLEDGE_SEARCH_LIMIT) as Found[]
  }
  return db.prepare(`SELECT n.id, n.title, human_notes_fts.body AS body,
      snippet(human_notes_fts, -1, '«', '»', '…', ${WORDS_SHOWN}) AS snippet
    FROM human_notes_fts JOIN human_notes n ON n.num = human_notes_fts.rowid
    WHERE human_notes_fts MATCH ? AND n.id IN (SELECT value FROM json_each(?)) ORDER BY rank, n.id LIMIT ?`)
    .all(match, among, KNOWLEDGE_SEARCH_LIMIT) as Found[]
}

function hit({ id, title, body, snippet }: Found, words: readonly string[]) {
  const text = `${title}\n${body ?? ""}`.toLowerCase()
  const shown = snippet ?? (body ?? "").split(/\s+/).filter(Boolean).slice(0, WORDS_SHOWN).join(" ")
  return {
    path: pathOf(id), title, snippet: shown.replace(/\s+/g, " ").slice(0, KNOWLEDGE_SNIPPET_CHAR_CAP),
    matchCount: words.reduce((sum, word) => sum + text.split(word).length - 1, 0),
  }
}

export function searchForAgent(res: ServerResponse, at: AgentNotes, query: string, words: string): void {
  const found = searched(at, readable(at).map((one) => one.id), asked(words))
  const notice = marked(at, found.map((one) => one.id))
  const terms = words.toLowerCase().split(/\s+/).filter(Boolean)
  const results = found.map((one) => hit(one, terms))
  json(res, { ...notice, query, results, ...(results.length ? { hint: "Next: read_note { path }." } : {}) })
}

/* ── Making and changing ────────────────────────────────────────────────────── */

/** One line, as an agent note's title is. */
function titled(res: ServerResponse, value: string): string | undefined {
  const title = value.trim()
  if (title && title.length <= TITLE_MAX && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(title)) return title
  json(res, { error: `title must be 1-${TITLE_MAX} characters on one line` }, 400)
  return undefined
}

const mayEdit = (at: AgentNotes, noteId: string) => (): boolean => accessTo(at, noteId).access === "edit"

/** Writes a new note's document. What came of it, or why it was refused. */
const start = (at: AgentNotes, noteId: string, title: string, markdown: string): Promise<AgentWrote | Refusal> =>
  holding(at, noteId, async (note) => {
    const by = author(at)
    const written = await note.write(by, agentStartOfNote(noteId, title, markdown), mayEdit(at, noteId), "made")
    if ("refused" in written) return written.refused
    // The title and words a list shows of it. If they cannot be read now they are when the note is next open.
    if (!("line" in written.result!)) await note.recordFiles(by)
    return written.result!
  })

export async function createForAgent(res: ServerResponse, at: AgentNotes, given: { title: string; body: string }): Promise<void> {
  const person = chatActsFor(at.db, at.sessionId)
  if (!person) return json(res, { error: NOBODY }, 403)
  const title = titled(res, given.title)
  if (title === undefined) return
  // As a person's own new note is given its owner.
  const owner = personalSlots(at.db, person).includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : person
  const noteId = addNote(at.db, { owner, title, folder: "" })
  let read: NoteRead | undefined
  try {
    const wrote = await start(at, noteId, title, given.body)
    if (wrote === "denied") return json(res, { error: NOBODY }, 403)
    if (typeof wrote === "string") return refused(res, pathOf(noteId), wrote)
    if ("line" in wrote) return json(res, { error: wrote.line }, 400)
    read = wrote.read
  } finally {
    if (!read) {
      at.notes().discard(noteId)
      dropNewNote(at.db, noteId)
    }
  }
  tellNoteChanged(at.emit, noteId, "made")
  give(res, at, noteId, { read, status: 201 })
}

export interface AgentUpdate {
  path: string
  expectedRevision: string
  title?: string
  body?: string
  append?: string
}

/** The held record of what the agent was given. */
function recordOf(res: ServerResponse, at: AgentNotes, noteId: string, revision: string): HeldRead | undefined {
  const read = heldRead(at.db, noteId, revision)
  if (read) return read
  return void json(res, { error: "This revision is no longer held: read the note again. Nothing was changed." }, 409)
}

/** Counts the save against the minute, or says how long to wait. */
function withinLimit(res: ServerResponse, at: AgentNotes, noteId: string): boolean {
  const wait = countSave(employeeOf(at) ?? UNNAMED_AGENT, noteId)
  if (wait === undefined) return true
  res.setHeader("Retry-After", wait)
  json(res, { error: `Too many saves to this note in a minute. Try again in ${wait} seconds.` }, 429)
  return false
}

type Save = AgentUpdate & { noteId: string; read: HeldRead }

/** Writes the save into the note. Nothing has been changed where it answers with a refusal. */
const save = (at: AgentNotes, { noteId, read, title, body, append }: Save): Promise<AgentWrote | Refusal> =>
  holding(at, noteId, async (note) => {
    const by = author(at)
    const written = await note.write(by, agentSaveOfNote({ noteId, read, title, body, append }), mayEdit(at, noteId))
    if ("refused" in written) return written.refused
    // A list is read again as soon as this answers, so the row has the title by then.
    if (title !== undefined) await note.recordFiles(by)
    return written.result!
  })

function notSaved(res: ServerResponse, at: AgentNotes, noteId: string, why: Refusal): void {
  const path = pathOf(noteId)
  // Access, a lock or a stop may have changed while the note was reached for, and is then said as itself.
  if (why !== "denied") return refused(res, path, why)
  if (mayChange(res, at, noteId, path)) json(res, { error: READ_ONLY.other }, 403)
}

/** A save that may be made: by a chat that may change the note, of a title that is one, against a text still held. */
function toSave(res: ServerResponse, at: AgentNotes, asked: AgentUpdate): Save | undefined {
  const noteId = ADDRESS.exec(asked.path)?.[1] ?? ""
  if (!mayChange(res, at, noteId, asked.path)) return undefined
  const title = asked.title === undefined ? undefined : titled(res, asked.title)
  if (asked.title !== undefined && title === undefined) return undefined
  const read = recordOf(res, at, noteId, asked.expectedRevision)
  return read && { ...asked, title, noteId, read }
}

/** Takes a save off its record, so that it may be sent again. */
function notMade(at: AgentNotes, { noteId, expectedRevision }: Save, sent: string): void {
  const saved = heldRead(at.db, noteId, expectedRevision)?.saved ?? []
  noteSaves(at.db, noteId, expectedRevision, saved.filter((one) => one !== sent))
}

const wasMade = (wrote: AgentWrote | Refusal | undefined): boolean =>
  wrote !== undefined && typeof wrote !== "string" && !("line" in wrote)

/** Makes the save, having put it on its record first, so that the same one sent again meanwhile finds it there. */
async function once(at: AgentNotes, asked: Save, sent: string): Promise<AgentWrote | Refusal> {
  noteSaves(at.db, asked.noteId, asked.expectedRevision, [...(asked.read.saved ?? []), sent])
  let wrote: AgentWrote | Refusal | undefined
  try {
    wrote = await save(at, asked)
    return wrote
  } finally {
    if (!wasMade(wrote)) notMade(at, asked, sent)
  }
}

function saved(res: ServerResponse, at: AgentNotes, noteId: string, wrote: AgentWrote | Refusal): void {
  if (typeof wrote === "string") return notSaved(res, at, noteId, wrote)
  if ("line" in wrote) return json(res, { error: wrote.line }, 400)
  tellNoteChanged(at.emit, noteId, "updated")
  const { read, broughtBack, removed } = wrote
  give(res, at, noteId, {
    read, extra: { ...(broughtBack.length ? { broughtBack } : {}), ...(removed.length ? { removed } : {}) },
  })
}

export async function updateForAgent(res: ServerResponse, at: AgentNotes, asked: AgentUpdate): Promise<void> {
  // From here to the write nothing is awaited.
  const ready = toSave(res, at, asked)
  if (!ready) return
  const sent = saveOf(at.sessionId, [ready.title, ready.body, ready.append])
  // Answered with the note as it now is: it is not made a second time.
  if (ready.read.saved?.includes(sent)) return readForAgent(res, at, ready.path)
  if (!withinLimit(res, at, ready.noteId)) return
  saved(res, at, ready.noteId, await once(at, ready, sent))
}
