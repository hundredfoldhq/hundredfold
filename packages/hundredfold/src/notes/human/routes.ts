/**
 * The routes of a person's own notes (specs/025-notes-canvas/contracts/gateway.md, T024): the operator's gateway and a
 * board member's router both answer them here. Every one is for a person at the app. Agents read and write notes through
 * their tools, so a chat is answered here as for a note that is not there, and so is anybody who may not read the note,
 * whatever else is wrong with what they sent.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { hasAuthSessionWithoutUser } from "../../gateway/auth.js"
import { badRequest, json, matchRoute, notFound } from "../../gateway/route-helpers.js"
import { logger } from "../../shared/logger.js"
import { departmentScope } from "../../work-items/department-scope.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { appReader, audienceOf, mayActOnNote, reachableNotes, UNNAMED_AGENT, type Unsigned } from "./access.js"
import { appStart, appStartsOf } from "./app-starts.js"
import { copy } from "./copy-routes.js"
import { tellNoteChanged } from "./events.js"
import { exportNote } from "./export-route.js"
import { changes, dismiss, restoreVersion, undo, version, versions } from "./history-routes.js"
import { markdownOfNote, startOfNote, titleOfNote, type DrawnNote, type Refusal } from "./live.js"
import {
  addNote, departmentsOf, dropNewNote, isDeleted, letAgentBack, listedNotes, markDeleted, markRestored, peopleOf, setFolder,
  stopAgent, stopsOf, storedTitle, writeSettings, type NoteSettings,
} from "./note-rows.js"
import { purgeNote } from "./purge.js"
import {
  access, answerNote, fields, forbidden, holding, listed, mayEdit, onlyOwner, refused, refusedAction, whileDeleted, writer,
  type Ask, type NoteAsk, type NoteGateway,
} from "./route-ask.js"
import { searchNotes, wantedWords } from "./search.js"
import { share, sharing, unshare } from "./share-routes.js"

export type { NoteGateway }

const TITLE_MAX = 500
const FOLDER_MAX = 500
const QUERY_MAX = 200
const MARKS = ["<mark>", "</mark>"] as const

type OnNote = "read" | "change" | "delete" | "restore" | "settings" | "changes" | "versions" | "copy" | "export" | "appStart" | "sharing"
/** What is asked about one thing that belongs to a note, which the address names as well. */
type OnPart = "stop" | "letBack" | "share" | "unshare" | "undo" | "version" | "restoreVersion" | "dismiss"
export type NoteRoute =
  | { kind: "list" }
  | { kind: "make" }
  | { kind: OnNote; id: string }
  | { kind: OnPart; id: string; part: string }

const ON_ONE: Readonly<Record<string, "read" | "change" | "delete">> = { GET: "read", PATCH: "change", DELETE: "delete" }

const WHOLE: ReadonlyArray<[method: string, path: string, kind: OnNote]> = [
  ["POST", "/api/human-notes/:id/restore", "restore"],
  ["PUT", "/api/human-notes/:id/access", "settings"],
  ["GET", "/api/human-notes/:id/people", "sharing"],
  ["GET", "/api/human-notes/:id/changes", "changes"],
  ["GET", "/api/human-notes/:id/versions", "versions"],
  ["POST", "/api/human-notes/:id/copy", "copy"],
  ["GET", "/api/human-notes/:id/export", "export"],
  ["PUT", "/api/human-notes/:id/app-starts", "appStart"],
]

const PARTS: ReadonlyArray<[method: string, path: string, kind: OnPart]> = [
  ["PUT", "/api/human-notes/:id/stops/:part", "stop"],
  ["DELETE", "/api/human-notes/:id/stops/:part", "letBack"],
  ["PUT", "/api/human-notes/:id/people/:part", "share"],
  ["DELETE", "/api/human-notes/:id/people/:part", "unshare"],
  ["POST", "/api/human-notes/:id/changes/:part/undo", "undo"],
  ["GET", "/api/human-notes/:id/versions/:part", "version"],
  ["POST", "/api/human-notes/:id/versions/:part/restore", "restoreVersion"],
  ["DELETE", "/api/human-notes/:id/unplaced/:part", "dismiss"],
]

/** What is asked of one part of a note, by the address of the part. */
function partRoute(method: string, pathname: string): NoteRoute | undefined {
  for (const [asked, path, kind] of WHOLE) {
    const found = asked === method ? matchRoute(path, pathname) : null
    if (found) return { kind, id: found.id! }
  }
  for (const [asked, path, kind] of PARTS) {
    const found = asked === method ? matchRoute(path, pathname) : null
    if (found) return { kind, id: found.id!, part: found.part! }
  }
  return undefined
}

export function noteRoute(method: string, pathname: string): NoteRoute | undefined {
  if (pathname === "/api/human-notes") {
    if (method === "GET") return { kind: "list" }
    return method === "POST" ? { kind: "make" } : undefined
  }
  const one = ON_ONE[method] ? matchRoute("/api/human-notes/:id", pathname) : null
  return one ? { kind: ON_ONE[method]!, id: one.id! } : partRoute(method, pathname)
}

/** One line. Null for what is not a title. */
function titleFrom(value: unknown): string | null {
  if (typeof value !== "string") return null
  const title = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
  return title.length > TITLE_MAX ? null : title
}

/** `a/b`, or "" at the top. Null for what is not a folder. */
function folderFrom(value: unknown): string | null {
  if (typeof value !== "string" || value.length > FOLDER_MAX || /[\u0000-\u001f\u007f\\]/.test(value)) return null
  const names = value === "" ? [] : value.split("/").map((name) => name.trim())
  return names.some((name) => name === "" || name === "." || name === "..") ? null : names.join("/")
}

/** Undefined for a field that was not sent, null for one that is wrong. */
const given = <T>(value: unknown, read: (value: unknown) => T | null): T | null | undefined =>
  value === undefined ? undefined : read(value)

/** `?q=` keeps the notes every word is in, in the order found, each with the words round the first match. */
function list({ req, res, gateway: { db, operatorName }, slots }: Ask): void {
  const reached = reachableNotes(db, { kind: "person", slots: slots() })
  const asked = new URL(req.url ?? "/", "http://localhost").searchParams.get("q")
  if (asked === null) return json(res, { notes: listedNotes(db, reached, operatorName) })
  if (asked.length > QUERY_MAX) return badRequest(res, `A search is text of at most ${QUERY_MAX} characters`)
  const hits = searchNotes(db, reached.map((one) => one.id), { wanted: wantedWords(asked), marks: MARKS })
  const found = new Set(hits.map((hit) => hit.id))
  const rows = new Map(listedNotes(db, reached.filter((one) => found.has(one.id)), operatorName).map((row) => [row.id, row]))
  json(res, { notes: hits.map(({ id, snippet }) => ({ ...rows.get(id)!, found: { snippet } })) })
}

/** Writes the new note's document, and the title and words a list shows of it. */
function start(ask: NoteAsk, title: string): Promise<Refusal | undefined> {
  const by = { person: writer(ask) }
  return holding(ask, async (note) => {
    const written = await note.write(by, startOfNote(ask.noteId, title), () => mayEdit(ask), "made")
    if ("refused" in written) return written.refused
    // If the words cannot be read now they are when the note is next open.
    await note.recordFiles(by)
    return undefined
  })
}

/** What a new note is asked to be, or undefined once it has been told why not. */
function newNoteFrom(res: ServerResponse, body: Record<string, unknown>): { title: string; folder: string } | undefined {
  if (body.fromNote !== undefined) return void badRequest(res, "Copying an agents' note is not available yet")
  const title = given(body.title, titleFrom)
  const folder = given(body.folder, folderFrom)
  if (title === null) return void badRequest(res, `A title is text of at most ${TITLE_MAX} characters`)
  if (folder === null) return void badRequest(res, "A folder is names with / between them")
  return { title: title ?? "", folder: folder ?? "" }
}

async function make(ask: Ask): Promise<void> {
  const body = await fields(ask)
  const asked = body && newNoteFrom(ask.res, body)
  if (!asked) return
  // Reading the body takes a while, and who is asking is judged as they now are.
  const slots = ask.slots()
  if (slots.length === 0) return notFound(ask.res)
  // As a private board's owner is chosen.
  const owner = slots.includes(OPERATOR_ASSIGNEE) ? OPERATOR_ASSIGNEE : writer(ask)
  const { db, notes, emit } = ask.gateway
  const one: NoteAsk = { ...ask, noteId: addNote(db, { owner, ...asked }) }
  let made = false
  try {
    const why = await start(one, asked.title)
    if (why) return refused(ask.res, why)
    made = true
  } finally {
    if (!made) {
      notes().discard(one.noteId)
      dropNewNote(db, one.noteId)
    }
  }
  tellNoteChanged(emit, one.noteId, "made")
  answerNote(one, 201)
}

/** The text for the first draw and the sizes of its apps, or why there is none. */
async function firstDraw(ask: NoteAsk): Promise<{ markdown: string | null; apps: DrawnNote["apps"]; problem?: Refusal }> {
  const may = (): boolean => access(ask) !== "none"
  const without = (problem: Refusal) => ({ markdown: null, apps: [], problem })
  try {
    const read = await holding(ask, (note) => note.read({ person: writer(ask) }, markdownOfNote(ask.noteId), may))
    return "refused" in read ? without(read.refused) : read.result
  } catch (error) {
    logger.warn(`Note ${ask.noteId} could not be drawn as text: ${String(error)}`)
    return without("unreadable")
  }
}

/** Who gets into the app signed in to no account, as `Audience` is told. */
function unsignedIn({ signInRequired, home }: NoteGateway): Unsigned {
  if (!signInRequired) return "anyone"
  return hasAuthSessionWithoutUser(home) ? "paired" : undefined
}

/**
 * The agents' note this one was made from, for whoever may open agents' notes. A board member's requests reach none of
 * those: they are answered by the member router, which asks the same question as here.
 */
function madeFrom({ req, gateway: { db, accounts }, noteId }: NoteAsk): { madeFrom?: string } {
  if (accounts?.resolvePrincipal(req).kind === "member") return {}
  const from = db.prepare("SELECT made_from FROM human_notes WHERE id = ?").pluck().get(noteId) as string | null
  return from ? { madeFrom: from } : {}
}

async function read(ask: NoteAsk): Promise<void> {
  const text = await firstDraw(ask)
  const held = access(ask)
  if (held === "none") return notFound(ask.res)
  const { db, operatorName } = ask.gateway
  json(ask.res, {
    note: listed(ask, ask.noteId, held),
    ...text,
    audience: audienceOf(db, ask.slots(), ask.noteId, operatorName, () => unsignedIn(ask.gateway)),
    appStarts: appStartsOf(ask),
    ...madeFrom(ask),
    // Whoever may edit may stop an agent here, so is told which are stopped.
    ...(held === "read" ? {} : { stopped: stopsOf(db, ask.noteId, operatorName) }),
    ...(held === "owner" ? { departments: departmentsOf(db, ask.noteId), people: peopleOf(db, ask.noteId, operatorName) } : {}),
  })
}

async function retitle(ask: NoteAsk, title: string): Promise<Refusal | undefined> {
  const by = { person: writer(ask) }
  return holding(ask, async (note) => {
    const written = await note.write(by, titleOfNote(title), () => mayEdit(ask) && !isDeleted(ask.gateway.db, ask.noteId))
    if ("refused" in written) return written.refused
    // A list is read again as soon as this answers, so the row has the title by then.
    const recorded = await note.recordFiles(by)
    // Refused too while somebody types, with the title stored all the same: only a row without it is a failure.
    return "refused" in recorded && storedTitle(ask.gateway.db, ask.noteId) !== title ? recorded.refused : undefined
  })
}

/** Why this change may not be made, or nothing. */
function mayNotChange(ask: NoteAsk, { title, folder }: { title?: string; folder?: string }): boolean {
  const held = access(ask)
  if (held === "none") notFound(ask.res)
  else if (folder !== undefined && held !== "owner") onlyOwner(ask.res)
  else if (title !== undefined && held === "read") forbidden(ask.res, "You may read this note, not change it")
  else if (isDeleted(ask.gateway.db, ask.noteId)) whileDeleted(ask.res)
  else return false
  return true
}

async function change(ask: NoteAsk): Promise<void> {
  const body = await fields(ask)
  if (!body) return
  const title = given(body.title, titleFrom)
  const folder = given(body.folder, folderFrom)
  if (access(ask) === "none") return notFound(ask.res)
  if (title === null) return badRequest(ask.res, `A title is text of at most ${TITLE_MAX} characters`)
  if (folder === null) return badRequest(ask.res, "A folder is names with / between them")
  if (mayNotChange(ask, { title, folder })) return
  if (title !== undefined) {
    const why = await retitle(ask, title)
    if (why) return refused(ask.res, why)
  }
  // Writing the title takes a while, and access can be taken back meanwhile.
  if (folder !== undefined && access(ask) === "owner") setFolder(ask.gateway.db, ask.noteId, folder)
  tellNoteChanged(ask.gateway.emit, ask.noteId, "updated")
  answerNote(ask)
}

/** `?forever=1` purges a note in Deleted. */
function remove(ask: NoteAsk): void {
  if (refusedAction(ask, "delete")) return
  const { db, home, notes, emit } = ask.gateway
  const forever = new URL(ask.req.url ?? "/", "http://localhost").searchParams.get("forever") === "1"
  if (forever) {
    // A page left showing a note as deleted must not destroy one that has been restored since.
    if (!isDeleted(db, ask.noteId)) return json(ask.res, { error: "Delete this note first. Only a deleted note can be deleted for good." }, 409)
    tellNoteChanged(emit, ask.noteId, "purged", purgeNote({ db, home, notes: notes() }, ask.noteId))
    return json(ask.res, { status: "purged" })
  }
  const shared = db.prepare("SELECT person FROM human_note_people WHERE note_id = ?").pluck().all(ask.noteId) as string[]
  if (markDeleted(db, ask.noteId)) tellNoteChanged(emit, ask.noteId, "deleted", shared)
  answerNote(ask)
}

function restore(ask: NoteAsk): void {
  if (refusedAction(ask, "restore")) return
  if (markRestored(ask.gateway.db, ask.noteId)) tellNoteChanged(ask.gateway.emit, ask.noteId, "restored")
  answerNote(ask)
}

const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null)

/** Only a closed department is opened to: an open department's agents need nothing but the note open to the company. */
const closedDepartments = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length <= 100
    && value.every((one): one is string => typeof one === "string" && departmentScope(one) !== "open") ? value : null

/** What the settings asked for, or undefined once they have been refused as wrong. */
function settingsFrom(res: ServerResponse, body: Record<string, unknown>): NoteSettings | undefined {
  const locked = given(body.locked, flag)
  const openToCompany = given(body.openToCompany, flag)
  const departments = given(body.departments, closedDepartments)
  if (locked !== null && openToCompany !== null && departments !== null) return { locked, openToCompany, departments }
  return void badRequest(res, "locked and openToCompany are true or false, and departments is a list of closed departments")
}

/** Each thing asked for takes what it takes: opening and closing are an instance owner's alone (FR-034). */
function mayNotSet(ask: NoteAsk, { locked, openToCompany, departments }: NoteSettings): boolean {
  if (locked !== undefined && refusedAction(ask, locked ? "lock" : "unlock")) return true
  if ((openToCompany === undefined && departments === undefined) || !refusedByRole(ask)) return false
  forbidden(ask.res, "Only an instance owner can open a note to agents")
  return true
}

const refusedByRole = ({ gateway, req, noteId }: NoteAsk): boolean => !mayActOnNote(gateway.db, { ...gateway, req }, noteId, "open")

async function settings(ask: NoteAsk): Promise<void> {
  const body = await fields(ask)
  if (!body) return
  const held = access(ask)
  if (held === "none") return notFound(ask.res)
  if (held !== "owner") return onlyOwner(ask.res)
  const asked = settingsFrom(ask.res, body)
  if (!asked || mayNotSet(ask, asked)) return
  if (isDeleted(ask.gateway.db, ask.noteId)) return whileDeleted(ask.res)
  writeSettings(ask.gateway.db, ask.noteId, asked)
  tellNoteChanged(ask.gateway.emit, ask.noteId, "updated")
  answerNote(ask)
}

/** An agent's name, or what stands for a chat with none. */
const isAgentKey = (employee: string): boolean => employee === UNNAMED_AGENT || /^[^\u0000-\u001f\u007f@]{1,128}$/.test(employee)

function stops(ask: NoteAsk, employee: string, stop: boolean): void {
  if (!mayEdit(ask)) return forbidden(ask.res, "Only somebody who can edit this note can stop an agent in it")
  if (!isAgentKey(employee)) return badRequest(ask.res, "That is no agent's name")
  const { db, emit, operatorName } = ask.gateway
  if (isDeleted(db, ask.noteId)) return whileDeleted(ask.res)
  if (stop) stopAgent(db, ask.noteId, employee, writer(ask))
  else letAgentBack(db, ask.noteId, employee)
  tellNoteChanged(emit, ask.noteId, "updated")
  json(ask.res, { stopped: stopsOf(db, ask.noteId, operatorName) })
}

type NoteWork = (ask: NoteAsk, part: string) => void | Promise<void>

const ON_NOTE: Record<OnNote | OnPart, NoteWork> = {
  read,
  change,
  delete: remove,
  restore,
  settings,
  changes,
  versions,
  copy,
  export: exportNote,
  appStart,
  sharing,
  stop: (ask, employee) => stops(ask, employee, true),
  letBack: (ask, employee) => stops(ask, employee, false),
  share,
  unshare,
  undo,
  version,
  restoreVersion,
  dismiss,
}

export async function answerNoteRoute(req: IncomingMessage, res: ServerResponse, route: NoteRoute, gateway: NoteGateway): Promise<void> {
  if (!gateway.notesEnabled) return json(res, { error: "Notes are not enabled" }, 404)
  const slots = (): readonly string[] => {
    const reader = appReader(gateway.db, { ...gateway, req })
    return reader.kind === "person" ? reader.slots : []
  }
  if (slots().length === 0) return notFound(res)
  const ask: Ask = { req, res, gateway, slots }
  if (route.kind === "list") return list(ask)
  if (route.kind === "make") return make(ask)
  const one: NoteAsk = { ...ask, noteId: route.id }
  // Before anything else about the request is looked at.
  if (access(one) === "none") return notFound(res)
  return ON_NOTE[route.kind](one, "part" in route ? route.part : "")
}
