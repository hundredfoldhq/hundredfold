/**
 * What a session is told about its memory (specs/017-memory-stores/contracts/instructions.md): the Memory section of
 * its system prompt, and the line a later turn carries when what applies to it has changed. Both are built from
 * `sessionScope`, the resolver `GET /scope` answers from.
 */
import type { Database } from "better-sqlite3";
import { isCalendarRunSession } from "../calendar/runs/confine.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig, Session } from "../shared/types.js";
import { offeredDeposit, personName, privateBoardOfStore } from "./access.js";
import { pinnedPart } from "./pinned-section.js";
import { NO_MEMORY, NOWHERE_TO_WRITE } from "./refusals.js";
import { sessionScope, type SessionScope } from "./scope.js";
import { promptName, promptText } from "./store-names.js";
import type { StoreId } from "./types.js";

/** Opens the change notice, so a transcript sync can tell it from what the sender wrote. */
export const MEMORY_NOTICE_LABEL = "[Memory changed]";

/** What one session is told of its memory: its rules, and the words they are put in. */
export interface Told {
  scope: SessionScope;
  /** What an agent is told a store is called. */
  name(store: StoreId): string;
  /** Who it may file something personal for, without reading their store. */
  actsFor?: string;
}

/** A person's name as an agent is told it: free text, so it is kept to one short line. Empty when nothing of it shows. */
const toldPerson = (db: Database, person: string): string => promptText(personName(db, person));

/**
 * A personal store is named by its owner, since every personal board is called the same. The name is cut before the label
 * is added, and an owner with no name that shows leaves the store's own.
 */
function toldName(db: Database, store: StoreId): string {
  const owner = privateBoardOfStore(db, store)?.personalOwner;
  const name = owner ? toldPerson(db, owner) : "";
  return name ? `${name} (personal)` : promptName(store);
}

/** Who the session is offered a deposit for, as it is told them. */
function toldActsFor(db: Database, session: Session, scope: SessionScope): string | undefined {
  const person = offeredDeposit(db, session, scope);
  return person === undefined ? undefined : toldPerson(db, person) || "somebody";
}

/**
 * The session's memory rules, or null when it is told nothing of them: memory is off, it is held, or it is a scheduler
 * run, which has the calendar's tools and no other way to memory. It never fails the turn.
 */
export function toldMemory(config: HundredfoldConfig | undefined, sessionId: string | undefined): Told | null {
  if (!config || !sessionId || !memoryOn(config)) return null;
  try {
    const session = getSession(sessionId);
    if (!session || isCalendarRunSession(session)) return null;
    const db = initDb();
    const scope = sessionScope(db, session);
    if (!scope) return null;
    return { scope, name: (store) => toldName(db, store), actsFor: toldActsFor(db, session, scope) };
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not work out its memory, so it is told nothing of it: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

function because({ rule, todoId }: SessionScope): string {
  if (rule === "mark") return "because this session works with private content";
  if (rule === "scope") return "because this session is scoped to that department";
  if (rule === "todo") return `because this session started on ${todoId} on that board`;
  if (rule === "employee") return "because that is your department";
  return "because this session has no Todo and no department";
}

const recalls = ({ scope, name }: Told): string => scope.recall.map(name).join(" and ");

const list = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""));

/** Without the tool, the way in is the API, with the identity the session's shell holds (contracts/mcp-memory.md). */
const HTTP_HOW = [
  "Long-term memory is kept by the gateway. With no tool for it here, use its API:",
  'curl -s "$HUNDREDFOLD_GATEWAY_URL/api/memory/recall" -H "Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN" -H "x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID" -H "x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY" -H "Content-Type: application/json" -d \'{"query":"…"}\'',
  'To save, send `{"text":"…"}` to `/api/memory/entries` likewise.',
].join("\n");

const TOOL_HOW = "Long-term memory is kept by the gateway; use the `memory` tool.";

/** What to pass as `store` to reach a private one: its name is not an id, and `personal` alone means the acting-for person's. */
const passed = (store: StoreId): string => `store "${store}"`;

/**
 * Where the session's own store is private and it is not marked yet, it writes there by deposit and recalls it only by
 * naming it (FR-005a).
 */
const ownUnread = ({ scope }: Told): StoreId | null =>
  (!scope.marked && scope.writeStore !== null && !scope.recall.includes(scope.writeStore) ? scope.writeStore : null);

/** Whether the session may not be told its write store's name: it writes there and may not read it (FR-021). */
function unreadable(told: Told): boolean {
  const unread = ownUnread(told);
  return told.scope.writeHidden || (unread !== null && !told.scope.privates.includes(unread));
}

/** How a session's own private store is written and read before it is marked, when that is where it writes. */
function howToReadOwn(told: Told): string | undefined {
  const unread = ownUnread(told);
  return unread === null || unreadable(told)
    ? undefined
    : `Writes there are stored without showing you what it holds. To read it, name it (${passed(unread)}); that marks this session private for good.`;
}

/** Where the session writes, and how. */
function writeLines(told: Told): string[] {
  const { scope, name } = told;
  if (scope.writeStore === null) return [`- ${NOWHERE_TO_WRITE}`];
  const forCompany = scope.mayName.length ? ' To save something the whole company needs, write with store "company".' : "";
  if (unreadable(told)) return [`- Your writes go to a private store you cannot read; you are told only that they were stored.${forCompany}`];
  const own = howToReadOwn(told);
  return [`- You write to **${name(scope.writeStore)}**, ${because(scope)}.${forCompany}`, ...(own ? [`- ${own}`] : [])];
}

/** Why a session with a chat behind it that is not the operator's own reads no private memory, and how that changes. */
const CHAT_CLOSED = "Private memory is closed to this session, because an app, or a chat that is not the operator's own one-to-one chat, is behind it. "
  + "If it is the operator's own chat, the connector's `operatorId` setting opens it; where that is already set, `/new` starts a chat "
  + "that can use private memory.";

/**
 * What the session recalls, the private stores it may name besides, the deposit it may make, and what a mark refuses.
 * Nothing is said of a private store it may not read: not that there is one.
 */
function readLines(told: Told): string[] {
  const { scope, name, actsFor } = told;
  const unread = ownUnread(told);
  const others = scope.privates.filter((store) => store !== scope.writeStore && !scope.recall.includes(store));
  // A closed session reads no private store whatever it does, so nothing is said of marking itself.
  const more = !scope.closed && [unread !== null, others.length > 0, actsFor !== undefined].includes(true);
  const lines = [`- You recall from ${recalls(told)}.${more ? "" : " No other store is available to you."}`];
  if (others.length) {
    const each = others.map((store) => `${name(store)}, ${passed(store)}`).join("; ");
    lines.push(`- You may read these private stores by naming them: ${each}. Reading one marks this session private for good: only that board's members can open it.`);
  }
  if (actsFor !== undefined) {
    lines.push(`- You act for ${actsFor}. To file something personal for them without reading their store, write with store "personal". It tells you only that it was stored.`);
  }
  if (scope.marked && scope.writeStore !== null) lines.push("- This session can save memory nowhere else.");
  else if (!scope.marked && more) lines.push("- Once marked, this session can't save to shared memory or other private stores.");
  if (scope.closed) lines.push(`- ${CHAT_CLOSED}`);
  return lines;
}

/** The Memory section. `attached`: whether the session has the hundredfold tools. */
export function memorySection(told: Told, attached: boolean): string {
  if (told.scope.noMemory !== null) return `## Memory\n${NO_MEMORY[told.scope.noMemory]}`;
  return [
    "## Memory",
    attached ? TOOL_HOW : HTTP_HOW,
    ...writeLines(told),
    ...readLines(told),
    "- Save one fact at a time, in your own words, with what a later reader needs. Never save secrets.",
  ].join("\n");
}

/** The pinned entries for the section, when there are any. Like the rest of it, they never fail the turn. */
function pinned(sessionId: string, told: Told): ReturnType<typeof pinnedPart> {
  try {
    return pinnedPart(initDb(), sessionId, told);
  } catch (error) {
    logger.warn(`Session ${sessionId}: could not read its pinned memories, so its instructions have none: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

/**
 * The section of the session's system prompt, as `buildContext` takes it; none when it is told nothing. `summary` is
 * what stands for it when the prompt is over its limit, and where there are pinned entries it stands for it before
 * anything else in the prompt is shortened.
 */
export function memorySections(opts: { config?: HundredfoldConfig; sessionId?: string; hundredfoldMcpAttached?: boolean }): Array<{ marker: string; content: string; summary: string; yieldsFirst: boolean }> {
  const told = toldMemory(opts.config, opts.sessionId);
  if (!told) return [];
  const rules = memorySection(told, opts.hundredfoldMcpAttached === true);
  const part = pinned(opts.sessionId!, told);
  return [{
    marker: "## Memory",
    content: part ? `${rules}\n\n${part.text}` : rules,
    summary: part ? `${rules}\n\n${part.summary}` : rules,
    yieldsFirst: part !== null,
  }];
}

const HTTP_NOTICE_WORDS = 'POST {"query":"…"} to $HUNDREDFOLD_GATEWAY_URL/api/memory/recall, or {"text":"…"} to /api/memory/entries, '
  + "with Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN, x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY.";

const HTTP_NOTICE_HOW = `Long-term memory is kept by the gateway: ${HTTP_NOTICE_WORDS}`;

/** A process started while memory was off built its tool list without the tool, so this also gives the HTTP way. */
const TOOL_NOTICE_HOW = `Long-term memory is kept by the gateway; use the \`memory\` tool or, if your tools don't include it, ${HTTP_NOTICE_WORDS}`;

/** What a session that has just been handed private content is told, where it may read the store it now writes to. */
function markedNow({ scope, name }: Told): string | undefined {
  if (scope.writeStore === null || scope.received.length === 0) return undefined;
  const only = scope.received.length === 1 && scope.received[0] === scope.writeStore ? "that store" : name(scope.writeStore);
  return `This session has received private content from ${list(scope.received.map(name))}, so it is marked private for good. You can now save memory only to ${only}.`;
}

/**
 * Where the session writes and what it recalls, as they now are. A conversation that keeps the section it started with
 * learns only here how to read its own store, once that is private.
 */
function nowStands(told: Told): string {
  const { scope, name } = told;
  const writes = scope.writeStore === null
    ? NOWHERE_TO_WRITE
    : `You now write to ${unreadable(told) ? "a private store" : name(scope.writeStore)}, ${because(scope)}.`;
  return [writes, howToReadOwn(told), `You recall from ${recalls(told)}.`, scope.closed ? CHAT_CLOSED : undefined].filter(Boolean).join(" ");
}

/**
 * The one line that tells a resumed conversation what applies to it now. `introduce`: whether the conversation may
 * never have heard how to reach memory, so the line also says that. `newlyMarked`: whether it has not heard that the
 * session is marked.
 */
export function memoryNotice(told: Told, opts: { introduce?: { attached: boolean }; newlyMarked?: boolean } = {}): string {
  const { scope } = told;
  if (scope.noMemory !== null) return `${MEMORY_NOTICE_LABEL} ${NO_MEMORY[scope.noMemory]}`;
  const how = opts.introduce ? ` ${opts.introduce.attached ? TOOL_NOTICE_HOW : HTTP_NOTICE_HOW}` : "";
  const says = (opts.newlyMarked ? markedNow(told) : undefined) ?? nowStands(told);
  return `${MEMORY_NOTICE_LABEL} ${says}${how}`;
}
