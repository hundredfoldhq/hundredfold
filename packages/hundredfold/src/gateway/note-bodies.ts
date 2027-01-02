/**
 * The bodies `POST /api/notes` and `PUT /api/notes` take, asked the same of whoever sends them: the general router and the
 * router for a board member's own agent (held/notes.ts).
 */
import { NOTE_FILE_MAX_BYTES } from "../notes/store.js";

/** JSON escaping can expand one byte to six characters (for example NUL). */
export const NOTES_BODY_ROUTE_MAX_BYTES = NOTE_FILE_MAX_BYTES * 6 + 64_000;

export interface NoteCreateBody { title: string; body?: string; folder?: string }
export interface NoteUpdateBody { path: string; expectedRevision: string; title?: string; body?: string; append?: string }

type Read<T> = { ok: true; value: T } | { ok: false; error: string };

const refused = (error: string): { ok: false; error: string } => ({ ok: false, error });

const fieldsOf = (parsed: unknown): Record<string, unknown> =>
  (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {});

export function noteCreateBody(parsed: unknown): Read<NoteCreateBody> {
  const body = fieldsOf(parsed);
  if (typeof body.title !== "string") return refused("title is required and must be a string");
  if (body.body !== undefined && typeof body.body !== "string") return refused("body must be a string");
  if (body.folder !== undefined && typeof body.folder !== "string") return refused("folder must be a string");
  return { ok: true, value: { title: body.title, body: body.body as string | undefined, folder: body.folder as string | undefined } };
}

/** What of an update's changes is wrong, if anything is. */
function changeProblem(body: Record<string, unknown>): string | undefined {
  for (const field of ["title", "body", "append"] as const) {
    if (body[field] !== undefined && typeof body[field] !== "string") return `${field} must be a string`;
  }
  if (body.body !== undefined && body.append !== undefined) return "body and append are mutually exclusive";
  if (body.title === undefined && body.body === undefined && body.append === undefined) return "at least one of title, body, or append is required";
  return undefined;
}

export function noteUpdateBody(parsed: unknown): Read<NoteUpdateBody> {
  const body = fieldsOf(parsed);
  if (typeof body.path !== "string") return refused("path is required and must be a string");
  if (typeof body.expectedRevision !== "string") return refused("expectedRevision is required and must be a string");
  const problem = changeProblem(body);
  if (problem) return refused(problem);
  const { path, expectedRevision, title, body: text, append } = body as unknown as NoteUpdateBody;
  return { ok: true, value: { path, expectedRevision, title, body: text, append } };
}
