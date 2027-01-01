/**
 * Who pressed Start for a page of a custom app in a note (specs/025-notes-canvas: FR-048, data-model.md,
 * "human_note_app_starts"). A press is its person's alone: kept for the account that made it, told to nobody else, and
 * counted only while they have had the note without a break since (`heldSince`). Nothing in the note changes.
 */
import { badRequest, notFound } from "../../gateway/route-helpers.js"
import { isAppId, isAppPath } from "../../shared/gateway-events.js"
import { heldSince } from "./access.js"
import { appStartsSince, isDeleted, keepAppStart, type AppStart } from "./note-rows.js"
import { access, fields, whileDeleted, writer, type NoteAsk } from "./route-ask.js"

/** The caller's own presses that count now. */
export function appStartsOf(ask: NoteAsk): AppStart[] {
  const { db } = ask.gateway
  const since = heldSince(db, ask.slots(), ask.noteId)
  return since === undefined ? [] : appStartsSince(db, ask.noteId, writer(ask), since)
}

/** An app's first page starts by itself, so there is nothing to keep of it. */
const pressed = ({ app, path }: Record<string, unknown>): AppStart | undefined =>
  isAppId(app) && isAppPath(path) && path !== "/" ? { app, path } : undefined

/** Now, and after `since` even where both fall in one millisecond: whoever presses has the note already. */
const after = (since: string): string =>
  new Date(Math.max(Date.now(), since ? Date.parse(since) + 1 : 0)).toISOString()

/** In one transaction with the check, so that a press that crosses with taking access back leaves no row. */
function keep(ask: NoteAsk, start: AppStart): "kept" | "none" | "deleted" {
  const { db } = ask.gateway
  return db.transaction(() => {
    if (access(ask) === "none") return "none"
    if (isDeleted(db, ask.noteId)) return "deleted"
    keepAppStart(db, ask.noteId, writer(ask), start, after(heldSince(db, ask.slots(), ask.noteId)!))
    return "kept"
  }).immediate()
}

export async function appStart(ask: NoteAsk): Promise<void> {
  const body = await fields(ask)
  if (!body) return
  // Reading the body takes a while, and who may read the note is judged as it now is.
  if (access(ask) === "none") return notFound(ask.res)
  const start = pressed(body)
  if (!start) return badRequest(ask.res, "Send an app's id and a path below its first page")
  const done = keep(ask, start)
  if (done === "none") return notFound(ask.res)
  if (done === "deleted") return whileDeleted(ask.res)
  ask.res.writeHead(204)
  ask.res.end()
}
