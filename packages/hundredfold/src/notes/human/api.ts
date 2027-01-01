/**
 * Everything of people's notes that is reached over HTTP, for the two routers that answer it: the operator's gateway and a
 * board member's own, which is default-deny and has these addresses and no others of notes.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { initDb } from "../../shared/db.js"
import { tellNoteChanged } from "./events.js"
import { answerNoteFile, noteFileRoute } from "./file-routes.js"
import { createLiveNotes, type LiveNotes } from "./live.js"
import { answerNoteRoute, noteRoute, type NoteGateway } from "./routes.js"

export type { NoteGateway }

export type NotesAnswer = (req: IncomingMessage, res: ServerResponse, gateway: NoteGateway) => Promise<void>

/** What answers this request, or undefined for one that is not about people's notes. */
export function notesAnswer(method: string, pathname: string): NotesAnswer | undefined {
  const file = noteFileRoute(method, pathname)
  if (file) return (req, res, gateway) => answerNoteFile(req, res, file, gateway)
  const note = noteRoute(method, pathname)
  return note && ((req, res, gateway) => answerNoteRoute(req, res, note, gateway))
}

/** The gateway's one set of live notes, made when a note is first asked for. */
export function liveNotesOf(context: { humanNotes?: LiveNotes; emit: GatewayEmit }): LiveNotes {
  return (context.humanNotes ??= createLiveNotes(initDb(), { changed: (id) => tellNoteChanged(context.emit, id, "updated") }))
}
