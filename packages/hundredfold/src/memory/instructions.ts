/**
 * What a session is told about its memory (specs/017-memory-stores/contracts/instructions.md): the Memory section of
 * its system prompt, and the line a later turn carries when what applies to it has changed. Both are built from
 * `sessionScope`, the resolver `GET /scope` answers from.
 */
import { isCalendarRunSession } from "../calendar/runs/confine.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { NO_MEMORY, NOWHERE_TO_WRITE, writeStoreName } from "./refusals.js";
import { sessionScope, type SessionScope } from "./scope.js";
import { promptName } from "./store-names.js";

/** Opens the change notice, so a transcript sync can tell it from what the sender wrote. */
export const MEMORY_NOTICE_LABEL = "[Memory changed]";

/**
 * The session's memory rules, or null when it is told nothing of them: memory is off, it is held, or it is a scheduler
 * run, which has the calendar's tools and no other way to memory. It never fails the turn.
 */
export function toldScope(config: HundredfoldConfig | undefined, sessionId: string | undefined): SessionScope | null {
  if (!config || !sessionId || !memoryOn(config)) return null;
  try {
    const session = getSession(sessionId);
    return session && !isCalendarRunSession(session) ? sessionScope(initDb(), session) : null;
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

const recalls = (scope: SessionScope): string => scope.recall.map(promptName).join(" and ");

/** Without the tool, the way in is the API, with the identity the session's shell holds (contracts/mcp-memory.md). */
const HTTP_HOW = [
  "Long-term memory is kept by the gateway. With no tool for it here, use its API:",
  'curl -s "$HUNDREDFOLD_GATEWAY_URL/api/memory/recall" -H "Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN" -H "x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID" -H "x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY" -H "Content-Type: application/json" -d \'{"query":"…"}\'',
  'To save, send `{"text":"…"}` to `/api/memory/entries` likewise.',
].join("\n");

const TOOL_HOW = "Long-term memory is kept by the gateway; use the `memory` tool.";

/** The Memory section. `attached`: whether the session has the hundredfold tools. */
export function memorySection(scope: SessionScope, attached: boolean): string {
  if (scope.noMemory !== null) return `## Memory\n${NO_MEMORY[scope.noMemory]}`;
  const forCompany = scope.mayName.length ? ' To save something the whole company needs, write with store "company".' : "";
  const writes = scope.writeStore === null
    ? `- ${NOWHERE_TO_WRITE}`
    : `- You write to **${writeStoreName(scope, promptName)}**, ${because(scope)}.${forCompany}`;
  return [
    "## Memory",
    attached ? TOOL_HOW : HTTP_HOW,
    writes,
    `- You recall from ${recalls(scope)}. No other store is available to you.`,
    "- Save one fact at a time, in your own words, with what a later reader needs. Never save secrets.",
  ].join("\n");
}

/** The section of the session's system prompt, as `buildContext` takes it; none when it is told nothing. */
export function memorySections(opts: { config?: HundredfoldConfig; sessionId?: string; hundredfoldMcpAttached?: boolean }): Array<{ marker: string; content: string }> {
  const scope = toldScope(opts.config, opts.sessionId);
  return scope ? [{ marker: "## Memory", content: memorySection(scope, opts.hundredfoldMcpAttached === true) }] : [];
}

const HTTP_NOTICE_WORDS = 'POST {"query":"…"} to $HUNDREDFOLD_GATEWAY_URL/api/memory/recall, or {"text":"…"} to /api/memory/entries, '
  + "with Authorization: Bearer $HUNDREDFOLD_GATEWAY_TOKEN, x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY.";

const HTTP_NOTICE_HOW = `Long-term memory is kept by the gateway: ${HTTP_NOTICE_WORDS}`;

/** A process started while memory was off built its tool list without the tool, so this also gives the HTTP way. */
const TOOL_NOTICE_HOW = `Long-term memory is kept by the gateway; use the \`memory\` tool or, if your tools don't include it, ${HTTP_NOTICE_WORDS}`;

/**
 * The one line that tells a resumed conversation what applies to it now. `introduce`: whether the conversation may
 * never have heard how to reach memory, so the line also says that.
 */
export function memoryNotice(scope: SessionScope, introduce?: { attached: boolean }): string {
  if (scope.noMemory !== null) return `${MEMORY_NOTICE_LABEL} ${NO_MEMORY[scope.noMemory]}`;
  const how = introduce ? ` ${introduce.attached ? TOOL_NOTICE_HOW : HTTP_NOTICE_HOW}` : "";
  const writes = scope.writeStore === null ? NOWHERE_TO_WRITE : `You now write to ${writeStoreName(scope, promptName)}, ${because(scope)}.`;
  return `${MEMORY_NOTICE_LABEL} ${writes} You recall from ${recalls(scope)}.${how}`;
}
