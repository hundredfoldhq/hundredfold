/**
 * The two routes of a note's pictures and files (specs/025-notes-canvas/contracts/gateway.md, T025), for a person at the
 * app: the operator's gateway and a board member's router both answer them here. Anybody who may not have what they ask
 * for is answered as for a note that is not there.
 */
import type { Database } from "better-sqlite3"
import type { IncomingMessage, ServerResponse } from "node:http"
import path from "node:path"
import { streamFile } from "../../gateway/byte-range.js"
import { MultipartUploadError, readMultipartFile, sanitizeUploadFilename } from "../../gateway/files.js"
import { badRequest, json, matchRoute, notFound } from "../../gateway/route-helpers.js"
import { appReader, noteAccess, type ActionRequest } from "./access.js"
import { logger } from "../../shared/logger.js"
import { fileInReach, isPicture, NOTE_FILE_MAX_BYTES, openNoteFile, storeNoteFile, WaitingFull, type Upload } from "./files.js"

const NAME_MAX = 200

/** A long name is cut short before its extension, which is what a download is opened by. */
function shortName(name: string): string {
  const characters = Array.from(name)
  if (characters.length <= NAME_MAX) return name
  const extension = Array.from(path.extname(name))
  // Past this it is not an extension, only a dot somewhere in a long name.
  const kept = extension.length <= 16 ? extension : []
  return [...characters.slice(0, NAME_MAX - kept.length), ...kept].join("")
}

export type NoteFileRoute = { kind: "upload"; id: string } | { kind: "open"; id: string; source: string }

export function noteFileRoute(method: string, pathname: string): NoteFileRoute | undefined {
  const upload = method === "POST" ? matchRoute("/api/human-notes/:id/files", pathname) : null
  if (upload) return { kind: "upload", id: upload.id! }
  const one = method === "GET" ? matchRoute("/api/human-notes/:id/files/:source", pathname) : null
  return one ? { kind: "open", id: one.id!, source: one.source! } : undefined
}

/** What says who is asking, and where the notes are. */
export interface NoteFileGateway extends Omit<ActionRequest, "req"> {
  db: Database
  notesEnabled: boolean
}

interface Ask {
  req: IncomingMessage
  res: ServerResponse
  gateway: NoteFileGateway
  /** The person slots of whoever is asking now: none for anybody but a person at the app. */
  slots: () => readonly string[]
}

function mayEdit({ gateway: { db }, slots }: Ask, noteId: string): boolean {
  const access = noteAccess(db, { kind: "person", slots: slots() }, noteId)
  // Its owner can still read a deleted note, to restore it, and nothing is added to one.
  return (access === "edit" || access === "owner")
    && db.prepare("SELECT 1 FROM human_notes WHERE id = ? AND deleted_at IS NULL").get(noteId) !== undefined
}

/** The file a request carries, or undefined once it has been told why not. */
async function sentFile({ req, res }: Ask): Promise<{ bytes: Buffer; name: string } | undefined> {
  try {
    // The reader calls a file that reaches its limit cut off, so it is given one byte more than a file may be.
    const sent = await readMultipartFile(req, NOTE_FILE_MAX_BYTES + 1)
    if (sent.truncated || sent.buffer.length > NOTE_FILE_MAX_BYTES) return void json(res, { error: "A file may be 25 MB at most" }, 413)
    if (sent.buffer.length === 0) return void badRequest(res, "Send the file as a multipart field named file, with something in it")
    return { bytes: sent.buffer, name: shortName(sanitizeUploadFilename(sent.filename)) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return void json(res, { error: message }, error instanceof MultipartUploadError ? error.status : 400)
  }
}

/** What a full disk, or a person's full share of it, is called by the file system and by the database. */
const NO_ROOM = new Set(["ENOSPC", "EDQUOT", "SQLITE_FULL"])

/** Stores it and says so, or says why not. Nothing of it is left behind when it fails. */
function store({ res, gateway: { db, home } }: Ask, sent: Upload): void {
  try {
    const file = storeNoteFile(db, home, sent)
    return file ? json(res, { file }, 201) : notFound(res)
  } catch (error) {
    if (error instanceof WaitingFull) return json(res, { error: error.message }, 429)
    if (!NO_ROOM.has((error as { code?: string }).code ?? "")) throw error
    logger.error(`A file of note ${sent.noteId} was not stored: there is no room on the disk`)
    return json(res, { error: "There is no room on the disk for this file" }, 507)
  }
}

async function upload(ask: Ask, noteId: string): Promise<void> {
  if (!mayEdit(ask, noteId)) return notFound(ask.res)
  const sent = await sentFile(ask)
  if (!sent) return
  // Reading the file takes a while, and access can be taken back meanwhile.
  if (!mayEdit(ask, noteId)) return notFound(ask.res)
  const slots = ask.slots()
  // The account's own slot where there is one: `@operator` is every owner until the operator's account is confirmed.
  const person = slots.find((slot) => slot.startsWith("user:")) ?? slots[0]!
  store(ask, { noteId, person, ...sent })
}

async function open({ req, res, gateway: { db, home }, slots }: Ask, noteId: string, source: string): Promise<void> {
  const reader = slots()
  if (noteAccess(db, { kind: "person", slots: reader }, noteId) === "none" || !fileInReach(db, noteId, source, reader)) return notFound(res)
  const file = openNoteFile(db, home, noteId, source)
  if (!file) return notFound(res)
  await streamFile(req, res, file.path, {
    mime: file.type,
    filename: file.name,
    disposition: isPicture(file.type) ? "inline" : "attachment",
    cacheHeaders: {
      // A browser keeps nothing of a note but its address (FR-032), and access can be taken back at any time.
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  })
}

export async function answerNoteFile(req: IncomingMessage, res: ServerResponse, route: NoteFileRoute, gateway: NoteFileGateway): Promise<void> {
  if (!gateway.notesEnabled) return json(res, { error: "Notes are not enabled" }, 404)
  const slots = (): readonly string[] => {
    const reader = appReader(gateway.db, { ...gateway, req })
    return reader.kind === "person" ? reader.slots : []
  }
  if (slots().length === 0) return notFound(res)
  const ask: Ask = { req, res, gateway, slots }
  return route.kind === "upload" ? upload(ask, route.id) : open(ask, route.id, route.source)
}
