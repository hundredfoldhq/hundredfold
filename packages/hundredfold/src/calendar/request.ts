import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody } from "../gateway/http-helpers.js";
import { isJsonMediaType } from "../gateway/media-type.js";
import { badRequest, json, type ParsedRoute } from "../gateway/route-helpers.js";
import type { Database as DatabaseType } from "better-sqlite3";
import type { HookActor } from "../board-hooks/types.js";
import { initDb } from "../shared/db.js";
import { CALENDAR_FORBIDDEN, mayChangeSettings, resolveCalendarOwner, type CalendarCaller } from "./caller.js";
import type { ChangeAuthor } from "./changes.js";
import { actorOfChange } from "./hooks/actor.js";
import { ownerIsActive } from "./owner-active.js";
import { wordsBoards } from "./privacy/words.js";
import type { CalendarApiDeps } from "./routes.js";
import { readCalendarOwner } from "./store.js";
import { getWorkItem } from "../work-items/store.js";

/** What every calendar route does with a request: its body, its caller, the calendar it names, and its refusals. */

export const CALENDAR_BODY_MAX_BYTES = 64 * 1024;

export interface CalendarRequest {
  req: IncomingMessage;
  res: ServerResponse;
  route: ParsedRoute;
  deps: CalendarApiDeps;
  params: Record<string, string>;
}

export interface CalendarRoute {
  method: string;
  pattern: string;
  run(r: CalendarRequest): void | Promise<void>;
}

/** A refusal thrown from a route's rules, answered with its status and `{ error, code }`. */
export class CalendarError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "CalendarError";
  }
}

export const invalid = (message: string): CalendarError => new CalendarError(400, "calendar_invalid", message);
export const missing = (what: string): CalendarError => new CalendarError(404, "calendar_not_found", `No such ${what}`);

/** A JSON object body, or undefined once the answer is written. */
export async function readCalendarBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  if (!isJsonMediaType(req.headers["content-type"])) return void badRequest(res, "request body must be JSON");
  const parsed = await readJsonBody(req, res, { maxBytes: CALENDAR_BODY_MAX_BYTES, rejectDuplicateTopLevelKeys: true });
  if (!parsed.ok) return undefined;
  if (parsed.body && typeof parsed.body === "object" && !Array.isArray(parsed.body)) return parsed.body as Record<string, unknown>;
  badRequest(res, "request body must be a JSON object");
  return undefined;
}

/** The body of a request that may carry none: empty when there is none, undefined once the answer is written. */
export async function readOptionalBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const length = Number(req.headers["content-length"] ?? 0);
  if (length === 0 && !req.headers["transfer-encoding"]) return {};
  return readCalendarBody(req, res);
}

/**
 * An agent changes nothing on a calendar its owner has not turned on: they would be told of a booking they cannot see and
 * nothing keeps (call C51). A person is shown that theirs is off.
 */
function refuseTurnedOff(r: CalendarRequest, caller: CalendarCaller, owner: string): void {
  if (caller.kind !== "session" || r.route.method === "GET" || readCalendarOwner(initDb(), owner)?.enabled === true) return;
  throw new CalendarError(409, "calendar_not_enabled", `The calendar of ${owner} is not turned on. Only its owner can turn it on, in the app under Calendar`);
}

/**
 * A write to a calendar's settings (its zone, its default schedule, its schedules) is its owner's, or a session acting for them:
 * not one an owner granted, one that acts for nobody, or a scheduler run (call 12). Whoever may use the calendar may read them.
 */
export function refuseSettingsWrite(caller: CalendarCaller, owner: string): void {
  if (!mayChangeSettings(caller, owner)) {
    throw new CalendarError(403, "calendar_config_forbidden", "Only the calendar's owner, or a session acting for them, may change its settings");
  }
}

/**
 * The calendar a request names (`owner`), if this caller may use it; else undefined once answered. A person whose
 * account went while their request was still arriving has no calendar any more, and nothing is written for them.
 */
export function ownerFor(r: CalendarRequest, caller: CalendarCaller, requested: unknown): string | undefined {
  const asked = resolveCalendarOwner(caller, requested);
  const resolved = asked.ok && caller.kind === "person" && !ownerIsActive(initDb(), asked.owner) ? CALENDAR_FORBIDDEN : asked;
  if (resolved.ok) {
    refuseTurnedOff(r, caller, resolved.owner);
    return resolved.owner;
  }
  json(r.res, { error: resolved.error, code: resolved.code }, resolved.status);
  return undefined;
}

/** As a change row names an employee or session that is not a person. */
export function sessionActor(actor: string): string {
  return actor.startsWith("session:") ? actor : `employee:${actor}`;
}

/** The session a caller is, when it is one. */
export const sessionOf = (caller: CalendarCaller): string | undefined => (caller.kind === "session" ? caller.sessionId : undefined);

/** Who a calendar change is recorded as (data-model.md, `calendar_changes.actor`). */
export function authorOf(caller: CalendarCaller, owner: string, reason?: string): ChangeAuthor {
  if (caller.kind === "session") return { actor: sessionActor(caller.actor), source: "tool", reason, sessionId: caller.sessionId };
  // The operator acting on `@operator`'s calendar is its owner, however they signed in.
  const actor = caller.operator && owner !== caller.slot ? "@operator" : caller.slot;
  return { actor, source: "web", reason };
}

/**
 * As `authorOf`, for a write whose words belong to the calendar and not to a Todo. A session carrying private content
 * that others of the calendar's readers may not read gives them as private words (plan call C56): the record holds none.
 */
export function authorWithWords(db: DatabaseType, caller: CalendarCaller, owner: string, reason?: string): ChangeAuthor {
  const boards = reason === undefined ? undefined : wordsBoards(db, caller, owner);
  return boards ? { ...authorOf(caller, owner), privateReason: { words: reason!, boards } } : authorOf(caller, owner, reason);
}

/** The same caller, as whoever is behind what the calendar then does by itself (causes.ts). */
export function causeOf(caller: CalendarCaller, owner: string): HookActor {
  const { actor, sessionId } = authorOf(caller, owner);
  return actorOfChange(actor, { sessionId });
}

/** Stop a write of a Todo's own fields, or of its close, that the caller's role does not take: thrown as the refusal's own answer. */
export function requireTodoWrite(r: CalendarRequest, item: { id: string }, what: "fields" | "close"): void {
  const current = getWorkItem(item.id);
  const refusal = current && r.deps.todoWrites?.[what](current);
  if (refusal) throw new CalendarError(refusal.status, refusal.code, refusal.error);
}
