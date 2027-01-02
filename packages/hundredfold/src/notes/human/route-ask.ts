/**
 * What every route about a person's note shares: who is asking, what `access.ts` says they may do as things now stand,
 * and how they are answered.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { readJsonBody } from "../../gateway/http-helpers.js"
import { badRequest, json, notFound } from "../../gateway/route-helpers.js"
import type { GatewayEmit } from "../../shared/gateway-events.js"
import { mayActOnNote, noteAccess, type NoteAccess, type PersonAction } from "./access.js"
import type { NoteFileGateway } from "./file-routes.js"
import type { LiveNote, LiveNotes, Refusal } from "./live.js"
import { isDeleted, listedNotes, writerOf, type ListedNote } from "./note-rows.js"

const BODY_MAX_BYTES = 16 * 1024

export interface NoteGateway extends NoteFileGateway {
  notes: () => LiveNotes
  emit: GatewayEmit
  /** What the operator is called, where a note says who it is from. */
  operatorName: string
  /**
   * Given by the router whose people may read agents' notes, which a board member's is not: the files the gateway reads
   * into chats itself, as configured, which are not offered to be copied.
   */
  agentNotes?: { alwaysInclude: unknown }
}

export interface Ask {
  req: IncomingMessage
  res: ServerResponse
  gateway: NoteGateway
  /** The person slots of whoever is asking now: none for anybody but a person at the app. */
  slots: () => readonly string[]
}

/** Somebody asking about one note, which they may read. */
export interface NoteAsk extends Ask {
  noteId: string
}

export const access = ({ gateway: { db }, slots, noteId }: NoteAsk): NoteAccess => noteAccess(db, { kind: "person", slots: slots() }, noteId)

export const mayEdit = (ask: NoteAsk): boolean => ["edit", "owner"].includes(access(ask))

export const writer = ({ slots }: Ask): string => writerOf(slots())

export const forbidden = (res: ServerResponse, error: string): void => json(res, { error }, 403)
export const onlyOwner = (res: ServerResponse): void => forbidden(res, "Only the note's owner can do this")
export const whileDeleted = (res: ServerResponse): void => json(res, { error: "This note is deleted. Restore it first." }, 409)

const REFUSED: Partial<Record<Refusal, [number, string]>> = {
  large: [413, "This would make the note larger than a note may be"],
  spent: [429, "Too much has been asked of your notes in the last minute. Try again shortly."],
  worn: [409, "This note can take no more writers"],
  closed: [422, "This note cannot be opened just now"],
}

export function refused(res: ServerResponse, why: Refusal): void {
  if (why === "denied" || why === "gone") return notFound(res)
  const [status, error] = REFUSED[why] ?? [503, "The note could not be reached just now. Try again."]
  json(res, { error }, status)
}

/** The fields a request carries, or undefined once it has been told why not. */
export async function fields({ req, res }: Ask): Promise<Record<string, unknown> | undefined> {
  const read = await readJsonBody(req, res, { allowEmpty: true, maxBytes: BODY_MAX_BYTES })
  if (!read.ok) return undefined
  const body = read.body ?? {}
  if (typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>
  return void badRequest(res, "Send a JSON object")
}

export function listed({ gateway }: Ask, noteId: string, held: NoteAccess): ListedNote {
  return listedNotes(gateway.db, [{ id: noteId, access: held as Exclude<NoteAccess, "none"> }], gateway.operatorName)[0]!
}

/** The note as it now is for whoever asked, who may have lost it meanwhile. */
export function answerNote(ask: NoteAsk, status = 200): void {
  const held = access(ask)
  return held === "none" ? notFound(ask.res) : json(ask.res, { note: listed(ask, ask.noteId, held) }, status)
}

export async function holding<T>({ gateway, noteId }: NoteAsk, work: (note: LiveNote) => Promise<T>): Promise<T> {
  const note = gateway.notes().open(noteId)
  try {
    return await work(note)
  } finally {
    note.release()
  }
}

/** Whether this is the owner at their own app (FR-036). Answers with the refusal otherwise. */
export function refusedAction(ask: NoteAsk, action: PersonAction): boolean {
  const { gateway, req, res, noteId } = ask
  if (mayActOnNote(gateway.db, { ...gateway, req }, noteId, action)) return false
  onlyOwner(res)
  return true
}

/** Whether a change to the note's words may not be asked for, once the refusal is answered. */
export function mayNotWrite(ask: NoteAsk): boolean {
  const held = access(ask)
  if (held === "none") notFound(ask.res)
  else if (held === "read") forbidden(ask.res, "You may read this note, not change it")
  else if (isDeleted(ask.gateway.db, ask.noteId)) whileDeleted(ask.res)
  else return false
  return true
}
