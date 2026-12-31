import { createHash } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { actorOfChange } from "./actor.js";
import type { HookActor } from "../../board-hooks/types.js";
import type { BoardHookConfig, CalendarHookEvent } from "../../shared/board-hooks-config.js";
import { getWorkItem } from "../../work-items/store.js";
import { dispatchRefusal } from "../privacy/dispatch-refusal.js";
import { BOARD_ONLY } from "../privacy/personal-employees.js";
import { boardMemberIdOf, privateBoardOfTodo, Visibility } from "../privacy/readable.js";
import type { RawEntry, RawEvent } from "./events.js";
import { readRun } from "../runs/store.js";
import { runHearer } from "../privacy/run-words.js";
import { joinNoteBehind, NOTE_UNRECORDED, type NoteBehind } from "../privacy/session-people.js";
import { writersNow } from "../../notes/human/authors.js";
import { noteBehindActor, noteBehindTodos, peopleBehindChat } from "../../notes/human/chat-people.js";

/**
 * What a calendar hook is told (FR-054, FR-073). A calendar holds every Todo of its owner, and a hook is the
 * instance's, so each hook is told only what it could be given on a Todo's own event (`board-hooks/dispatcher.ts`):
 * a Todo on a private board is named only to a hook whose one action is a session for an employee who may be given it,
 * and a run's own words only when it ran on the operator's calendar and nothing private is among what they can name
 * or its session carried (privacy/run-words.ts). To every other hook that time is busy time, with no Todo, title or
 * reason, as it is to a reader who is not on the board.
 *
 * Of a member's calendar it is told whose it is, what happened and how many changes there were, and nothing of them,
 * whatever board a Todo is on: only its owner may open it (`caller.ts`), and a hook is the operator's. An instance
 * owner is the operator, so a calendar of their account is told as the operator's own.
 */

export interface CalendarHookBase {
  version: 1;
  event: CalendarHookEvent;
  eventId: string;
  at: string;
  /** Whose calendar: `@operator` or `user:<id>`. */
  owner: string;
  actor: HookActor;
  /** Counts only, never a title. */
  summary: string;
  changes: Array<Record<string, unknown>>;
}

export interface CalendarHookPayload extends CalendarHookBase {
  fireId: string;
  hook: string;
  /** The hooks this firing passes through, oldest first, ending with this hook. */
  chain: string[];
}

/** Who a hook's actions hand the payload to. */
export type Audience = { kind: "employee"; employee: string } | { kind: "outside" };

/** A hook that only starts an employee's session gives the payload to that employee; a command or a message carries it out. */
export function audienceOf(hook: Pick<BoardHookConfig, "action">): Audience {
  const { spawn, command, notify } = hook.action;
  return spawn && !command && !notify ? { kind: "employee", employee: spawn.employee } : { kind: "outside" };
}

export interface Told {
  base: CalendarHookBase;
  /** The Todos on private boards the payload names, for the notice a session opens with. */
  named: string[];
}

const nobody = (db: DatabaseType): Visibility => new Visibility(db, { kind: "nobody" });

/**
 * Whether this audience may be given the Todo (as `allowedFor` decides it for a Todo's own event): any Todo not on a
 * private board; one on it only by a session for an employee who may be given it, which then carries the notice.
 */
function standing(db: DatabaseType, audience: Audience, todoId: string): "open" | "private" | "closed" {
  const item = getWorkItem(todoId);
  if (!item || !privateBoardOfTodo(db, item)) return "open";
  return audience.kind === "employee" && dispatchRefusal(db, item, audience.employee, BOARD_ONLY) === undefined ? "private" : "closed";
}

/** A run's words are on every entry of its event or on none, so it is asked once, however many there are. */
function narrowedWords(db: DatabaseType, raw: RawEvent, entries: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  if (raw.runId === null || !entries.some((entry) => entry.reason) || runHearer(db, nobody(db), new Set())(raw.runId)) return entries;
  return entries.map((entry) => (entry.reason ? { ...entry, reason: null } : entry));
}

type Entry = Exclude<RawEntry, { entity: "busy" } | { entity: "override" }>;

/** An entry about a Todo, as the audience may have it: whole, or as busy time, or (for a deadline) not at all. */
function todoEntry(db: DatabaseType, audience: Audience, entry: Entry, named: Set<string>): Record<string, unknown> | undefined {
  const where = standing(db, audience, entry.todoId);
  if (where === "private") named.add(entry.todoId);
  const title = getWorkItem(entry.todoId)?.title ?? null;
  // Of a deadline on a Todo a reader may not see there is nothing to say: the at-risk list leaves it out.
  if (entry.entity === "deadline") return where === "closed" ? undefined : { ...entry, title };
  const { todoId: _todoId, reason, ...rest } = entry;
  if (where === "closed") return { ...rest, private: true };
  return { ...rest, todoId: entry.todoId, title, reason, private: where === "private" };
}

function told(db: DatabaseType, audience: Audience, entry: RawEntry, named: Set<string>): Record<string, unknown> | undefined {
  if (entry.entity === "busy" || entry.entity === "override") return entry;
  return todoEntry(db, audience, entry, named);
}

/** What this hook may be told of an event, or undefined when nothing of it is the hook's to know. */
export function tellHook(db: DatabaseType, hook: Pick<BoardHookConfig, "action">, raw: RawEvent): Told | undefined {
  const audience = audienceOf(hook);
  const named = new Set<string>();
  const changes = raw.entries.flatMap((entry) => {
    const one = told(db, audience, entry, named);
    return one ? [one] : [];
  });
  if (changes.length === 0 && raw.entries.length > 0) return undefined;
  const opens = boardMemberIdOf(db, raw.owner) === undefined;
  return {
    base: {
      version: 1, event: raw.event, eventId: raw.eventId, at: raw.at, owner: raw.owner,
      actor: actorOfChange(raw.actor, raw), summary: raw.summary(changes.length), changes: opens ? narrowedWords(db, raw, changes) : [],
    },
    named: opens ? [...named] : [],
  };
}

/**
 * Who is behind the session a firing starts, for notes: whoever wrote the hook's words, whoever wrote what the payload quotes,
 * and whoever set it off. A busy time's title may be an outside calendar's, so one that is told is not recorded.
 */
export function noteBehindFiring(
  db: DatabaseType, hook: Pick<BoardHookConfig, "name" | "action">, base: CalendarHookBase, raw: RawEvent,
): NoteBehind {
  const told = base.changes as Array<{ entity?: string; todoId?: unknown; title?: unknown }>;
  const todoIds = told.flatMap((change) => (typeof change.todoId === "string" ? [change.todoId] : []));
  const run = raw.runId === null ? undefined : readRun(db, raw.runId)?.sessionId;
  return joinNoteBehind(
    writersNow(db, { kind: "calendar_hook", ref: hook.name }, [hook.name, hook.action.spawn?.prompt ?? null]),
    noteBehindTodos(db, todoIds),
    told.some((change) => change.entity === "busy" && change.title) ? NOTE_UNRECORDED : undefined,
    run ? peopleBehindChat(db, run) : undefined,
    ...(raw.causes.length > 0 ? raw.causes : [base.actor]).map((cause) => noteBehindActor(db, cause)),
  );
}

/** A fingerprint of what a hook was sent, for the run log: enough to tell two runs apart, nothing to read. */
export const digestOf = (payload: object): string => createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
