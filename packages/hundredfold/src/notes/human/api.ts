/**
 * Everything of people's notes that is reached over HTTP, for the two routers that answer it: the operator's gateway and a
 * board member's own, which is default-deny and has these addresses and no others of notes.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import type { CallerIdentity } from "../../gateway/session-comm-guards.js"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { initDb } from "../../shared/db.js"
import { notesOn } from "../../shared/notes-config.js"
import type { AgentNotes } from "./agent.js"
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
  return note && ((req, res, gateway) => {
    // Titles and words are in these answers: a browser keeps none of them beyond the open page (FR-032).
    res.setHeader("Cache-Control", "no-store")
    return answerNoteRoute(req, res, note, gateway)
  })
}

/** As `notesAnswer`, for a board member's router: members have no custom apps, so nothing of a press on Start. */
export function memberNotesAnswer(method: string, pathname: string): NotesAnswer | undefined {
  return noteRoute(method, pathname)?.kind === "appStart" ? undefined : notesAnswer(method, pathname)
}

/** The gateway's one set of live notes, made when a note is first asked for. */
export function liveNotesOf(context: { humanNotes?: LiveNotes; emit: GatewayEmit }): LiveNotes {
  return (context.humanNotes ??= createLiveNotes(initDb(), { changed: (id) => tellNoteChanged(context.emit, id, "updated") }))
}

/**
 * What answers a chat that asks for people's notes by a note tool or `search_knowledge` (agent.ts). Nothing for anybody
 * else, and nothing while Notes is off, when no chat is to be told of people's notes.
 */
export function agentNotesFor(
  context: {
    humanNotes?: LiveNotes; emit: GatewayEmit
    getConfig: () => { gateway?: { notesEnabled?: boolean }; portal?: { operatorName?: string } }
  },
  caller: CallerIdentity,
): AgentNotes | undefined {
  const config = context.getConfig()
  if (caller.kind !== "session" || !notesOn(config)) return undefined
  return {
    db: initDb(), notes: () => liveNotesOf(context), emit: context.emit, sessionId: caller.callerId,
    operatorName: config.portal?.operatorName ?? "Operator",
  }
}
