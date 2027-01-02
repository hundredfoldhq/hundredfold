/**
 * A board member's own agent and notes (specs/025-notes-canvas, FR-018 and FR-031): the four note tools, for people's notes
 * and no others. A member has no agent notes, so a list or a search that does not ask for people's notes is empty, and a
 * file's address or folder names nothing. What it may reach among people's notes is what the general routes would give its
 * chat (notes/human/agent.ts): what its person can.
 */
import { agentNotesFor } from "../../notes/human/api.js";
import {
  createForAgent, isPeoplePath, listForAgent, PEOPLE_HINT, peopleWords, readForAgent, updateForAgent, type AgentNotes,
} from "../../notes/human/agent.js";
import { hasControlBytes } from "../../shared/sanitize.js";
import { readJsonBody } from "../http-helpers.js";
import { noteCreateBody, noteUpdateBody, NOTES_BODY_ROUTE_MAX_BYTES } from "../note-bodies.js";
import { badRequest, json } from "../route-helpers.js";
import { readCleanSearchParam, SEARCH_QUERY_ROUTE_CHAR_CAP } from "../work-item-query.js";
import type { HeldContext } from "./context.js";

const NOT_THERE = "Not available to this assistant";

/** What answers for its chat, or nothing while Notes is off: then the routes are not there. */
function notesOf(held: HeldContext): AgentNotes | undefined {
  const chat = agentNotesFor(held.context, { kind: "session", callerId: held.session.id });
  if (!chat) json(held.res, { error: NOT_THERE }, 404);
  return chat;
}

export function listNotes(held: HeldContext): void {
  const chat = notesOf(held);
  if (!chat) return;
  const q = readCleanSearchParam(held.route.url, "q") ?? undefined;
  if (q && q.length > SEARCH_QUERY_ROUTE_CHAR_CAP) {
    return badRequest(held.res, `q is too long (${q.length} chars, max ${SEARCH_QUERY_ROUTE_CHAR_CAP}) — shorten the query`);
  }
  const words = peopleWords(q);
  if (words !== undefined) return listForAgent(held.res, chat, words);
  json(held.res, { notes: [], folders: [], peopleHint: PEOPLE_HINT });
}

export async function readNote(held: HeldContext): Promise<void> {
  const chat = notesOf(held);
  if (!chat) return;
  const path = held.route.url.searchParams.get("path");
  if (path !== null && hasControlBytes(path)) return badRequest(held.res, "path contains control bytes — pass a path returned by list_notes exactly");
  if (!path) return badRequest(held.res, "path is required");
  if (!isPeoplePath(path)) return json(held.res, { error: `no such note: ${path}` }, 404);
  await readForAgent(held.res, chat, path);
}

const sent = async (held: HeldContext) =>
  readJsonBody(held.req, held.res, { maxBytes: NOTES_BODY_ROUTE_MAX_BYTES, rejectDuplicateTopLevelKeys: true });

export async function createNote(held: HeldContext): Promise<void> {
  const chat = notesOf(held);
  if (!chat) return;
  const parsed = await sent(held);
  if (!parsed.ok) return;
  const asked = noteCreateBody(parsed.body);
  if (!asked.ok) return badRequest(held.res, asked.error);
  const { title, body, folder } = asked.value;
  // Any folder but people's is refused there, and nothing is made.
  await createForAgent(held.res, chat, { title, body: body ?? "", folder: folder ?? "" });
}

export async function updateNote(held: HeldContext): Promise<void> {
  const chat = notesOf(held);
  if (!chat) return;
  const parsed = await sent(held);
  if (!parsed.ok) return;
  const asked = noteUpdateBody(parsed.body);
  if (!asked.ok) return badRequest(held.res, asked.error);
  if (!isPeoplePath(asked.value.path)) return json(held.res, { error: `no such note: ${asked.value.path}` }, 404);
  await updateForAgent(held.res, chat, asked.value);
}
