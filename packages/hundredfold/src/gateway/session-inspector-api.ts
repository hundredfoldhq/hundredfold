import type { IncomingMessage, ServerResponse } from "node:http";
import { builtinMcpServerName } from "../mcp/builtin-name.js";
import { isMcpCapableEngine, resolveMcpServers } from "../mcp/resolver.js";
import { isBoardWalkTurn } from "../board-walk/started-sessions.js";
import { readTicks } from "../board-walk/store.js";
import { getSession } from "../sessions/registry.js";
import { listScheduledMessagesFor } from "../sessions/scheduled-messages.js";
import { readsScheduledMessage } from "./scheduled-messages-api.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import { initDb } from "../shared/db.js";
import type { SessionFallbackView } from "../shared/session-fallback-config.js";
import { installedSkillNames } from "../shared/skill-commands.js";
import type { Employee, HundredfoldConfig, Session } from "../shared/types.js";
import { isTerminalSession } from "../terminals/session.js";
import { departmentSkillAllowList, scopeDepartmentOfItem, scopedDepartmentOf } from "../work-items/department-scope.js";
import { toWorkItemLinkRole } from "../work-items/link-role.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { isDetachedFromTodo } from "../work-items/todo-detachments.js";
import { resolveScopedCaller } from "./department-scope/caller.js";
import { confineMcpToDepartment } from "./department-scope/mcp-servers.js";
import { json, matchRoute, notFound, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * `GET /api/sessions/:id/inspector`: what the chat's context inspector shows that no other route
 * serves (specs/014-hero-ui/contracts/http.md). The context meter reads `context-usage` and the
 * teammates read `children`; this route never repeats them. `/context` is a different route (the
 * message window around a search hit).
 *
 * Who may read it is who may read `GET /api/sessions/:id`: the member router refuses members before
 * any API route, and the department-scope gate holds a scoped session to its department (the route
 * is a `session` row in `department-scope/rules.ts`). Each section is what the gateway knows, or
 * null / an empty list when it knows nothing: the inspector hides those sections and never fills
 * them in.
 */

export interface InspectorTodo { id: string; title: string; status: string }

export interface InspectorAttachment { name: string; url: string; kind: "image" | "file"; size: number | null }

export interface SessionInspector {
  sessionId: string;
  todos: { main: InspectorTodo | null; others: InspectorTodo[] };
  engine: {
    engine: string;
    model: string | null;
    effort: string | null;
    fallback: { active: boolean; chain: string[] } | null;
    profile: string | null;
  };
  attachments: InspectorAttachment[];
  skills: string[];
  mcpServers: string[];
  spendUsd: number | null;
  /**
   * The messages waiting to be sent to this session, earliest first: what
   * `GET /api/sessions/:id/scheduled-messages` lists as pending, to the same readers (the operator
   * sees every sender's whose content it may read, a session caller only its own). Null where that route would refuse the
   * caller (not the operator, not an identified session): the inspector hides the section, as it
   * does for an empty list.
   */
  scheduledSends: InspectorScheduledSend[] | null;
}

/** One waiting send: when it goes (ISO 8601) and its text on one line (every line joined, whitespace collapsed, capped at 120 characters). */
export interface InspectorScheduledSend { id: string; at: string; preview: string }

/** The most Todos listed beside the main one, newest link first. */
export const INSPECTOR_OTHER_TODOS_MAX = 20;
/** The most attachments listed, newest first. */
export const INSPECTOR_ATTACHMENTS_MAX = 50;

export interface SessionInspectorOptions {
  getConfig: () => HundredfoldConfig;
  /** The gateway's verified view of who is calling. */
  resolveCaller: () => CallerIdentity;
  /** The session's fallback view, as `GET /api/sessions/:id` adds it. */
  fallbackView: (session: Session, scopedCaller: boolean) => SessionFallbackView;
  /** The declared Claude account the session was started on, by name (its key when no longer declared); null on its own login. */
  claudeProfile: (session: Session) => string | null;
  /** The employee the session runs as. */
  employee: (name: string) => Employee | undefined;
  /** What the private boards let this request see. */
  visibility: () => Visibility;
}

/** The longest preview of a waiting send's text. */
export const INSPECTOR_SEND_PREVIEW_MAX = 120;

/** The first 120 characters of a message on one line: whitespace runs, newlines included, become one space. */
function previewOf(message: string): string {
  return Array.from(message.replace(/\s+/g, " ").trim()).slice(0, INSPECTOR_SEND_PREVIEW_MAX).join("");
}

/** What the scheduled-messages list route would answer this caller, pending rows only; null where it refuses. */
function waitingSends(sessionId: string, caller: CallerIdentity, privacy: Visibility): InspectorScheduledSend[] | null {
  if (caller.kind !== "operator" && caller.kind !== "session") return null;
  const rows = listScheduledMessagesFor(sessionId, caller.kind === "session" ? { senderSessionId: caller.callerId } : {});
  return rows
    .filter((row) => row.status === "pending" && readsScheduledMessage(privacy, row))
    .map((row) => ({ id: row.id, at: row.sendAt, preview: previewOf(row.message) }));
}

const todoOf = (item: WorkItem): InspectorTodo => ({ id: item.id, title: item.title, status: item.status });

/**
 * The Todos a session is linked to. Main is the Todo its execute link names. The others are every
 * other Todo that linked it (a review or consult link, a delegation that landed in it, a link it
 * has since moved on from), newest first, leaving out any it was detached from.
 */
function linkedTodos(session: Session, visible: (item: WorkItem) => boolean): SessionInspector["todos"] {
  const linked = session.workItemId ? getWorkItem(session.workItemId) : undefined;
  const isMain = linked && toWorkItemLinkRole(session.workItemRole) === "execute" && visible(linked);
  const main = isMain ? linked : undefined;
  // The current link always counts, even with no event behind it (a link written before events were kept).
  const ids = [...(linked && !isMain ? [linked.id] : []), ...linkEventTodoIds(session.id), ...walkTodoIds(session)];
  return { main: main ? todoOf(main) : null, others: otherTodos(session.id, ids, main?.id, visible) };
}

/** How many ticks of the walk's log are searched for the one this session ran: a day and a half of hourly walks. */
const WALK_TICKS_SEARCHED = 40;

/**
 * The Todos a board walk's own turn acted on, in the order its tick recorded them: every decision the gateway carried
 * out or refused names its Todo there (board-walk/store.ts). The walk links no Todo to its session (one session
 * reaches the whole board, and a session links to one), so the tick log is where its scope is kept. Any other session: none.
 */
function walkTodoIds(session: Session): string[] {
  if (!isBoardWalkTurn(session)) return [];
  const tick = readTicks(WALK_TICKS_SEARCHED).find((record) => record.sessionId === session.id);
  return tick ? tick.entries.flatMap((entry) => (entry.workItemId ? [entry.workItemId] : [])) : [];
}

/** The inspector only shows the set: a turn's resolution already logs its configuration warnings, once per turn. */
const quiet = (): void => {};

/** Exported for the test that pins its plan to the index. */
export const SESSION_LINK_EVENTS_SQL = `
  SELECT work_item_id AS id, MAX(created_at) AS at, MAX(rowid) AS seq FROM work_item_events
  WHERE kind IN ('session_linked', 'delegation_landed')
    AND (CASE WHEN json_valid(detail) THEN json_extract(detail, '$.sessionId') END) = ?
  GROUP BY work_item_id
  ORDER BY at DESC, seq DESC
`;

/** The Todos whose link or delegation events name this session, newest first. */
function linkEventTodoIds(sessionId: string): string[] {
  // Read through idx_wi_events_session (work-items/migrate.ts): the kind filter and the expression must stay
  // exactly the index's, or this becomes a scan of the whole events table.
  const rows = initDb().prepare(SESSION_LINK_EVENTS_SQL).all(sessionId) as Array<{ id: string; at: string; seq: number }>;
  return rows.map((row) => row.id);
}

/** `ids` as Todos, once each and in order, without main, hidden ones or ones the session was detached from. */
function otherTodos(
  sessionId: string,
  ids: string[],
  mainId: string | undefined,
  visible: (item: WorkItem) => boolean,
): InspectorTodo[] {
  const others: InspectorTodo[] = [];
  const seen = new Set(mainId ? [mainId] : []);
  for (const id of ids) {
    if (others.length >= INSPECTOR_OTHER_TODOS_MAX) break;
    if (seen.has(id)) continue;
    seen.add(id);
    const item = getWorkItem(id);
    if (!item || !visible(item) || isDetachedFromTodo(sessionId, item.id)) continue;
    others.push(todoOf(item));
  }
  return others;
}

const FILE_URL = /^\/api\/files\/[A-Za-z0-9_-]{1,128}$/;

/** One media entry as an attachment, or null when it is not a file the gateway serves. */
function attachmentOf(entry: Record<string, unknown> | null | undefined): InspectorAttachment | null {
  const url = typeof entry?.url === "string" ? entry.url : "";
  if (!entry || !FILE_URL.test(url)) return null;
  return {
    name: typeof entry.name === "string" && entry.name ? entry.name : "File",
    url,
    kind: entry.type === "image" ? "image" : "file",
    size: typeof entry.size === "number" && Number.isFinite(entry.size) ? entry.size : null,
  };
}

/** A message's stored media column as a list of entries; empty when it does not parse as one. */
function mediaEntries(raw: string): Array<Record<string, unknown>> {
  try {
    const media: unknown = JSON.parse(raw);
    return Array.isArray(media) ? (media as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  }
}

/** The files uploaded into the session (attached to the messages sent to it), newest first, once each. */
function uploadedAttachments(sessionId: string): InspectorAttachment[] {
  const rows = initDb().prepare(`
    SELECT media FROM messages
    WHERE session_id = ? AND role = 'user' AND media IS NOT NULL AND media <> '' AND media <> '[]'
    ORDER BY timestamp DESC, rowid DESC
  `).all(sessionId) as Array<{ media: string }>;
  const out: InspectorAttachment[] = [];
  const seen = new Set<string>();
  for (const attachment of rows.flatMap((row) => mediaEntries(row.media).map(attachmentOf))) {
    if (!attachment || seen.has(attachment.url)) continue;
    seen.add(attachment.url);
    out.push(attachment);
    if (out.length >= INSPECTOR_ATTACHMENTS_MAX) break;
  }
  return out;
}

/** The skills the session can read: every installed one, or only those its department allows. */
function sessionSkills(session: Session): string[] {
  const installed = installedSkillNames();
  const allowed = departmentSkillAllowList(sessionScopeDepartment(session));
  const names = allowed ? allowed.filter((name) => installed.has(name)) : [...installed];
  return names.sort((a, b) => a.localeCompare(b));
}

/**
 * The MCP servers the gateway attaches to the session's turns, by name. The same decision as
 * `resolveEngineRunMcp` (sessions/engine-run-mcp.ts), without writing the engine's config file:
 * a purpose-built toolset is the whole surface, otherwise the employee's servers confined to the
 * session's department.
 */
function attachedMcpServers(session: Session, config: HundredfoldConfig, employee: Employee | undefined): string[] {
  if (!isMcpCapableEngine(session.engine)) return [];
  const builtin = builtinMcpServerName(config);
  if (employee?.toolset) return [builtin];
  const department = sessionScopeDepartment(session) ?? scopedDepartmentOf(employee?.name);
  const resolved = confineMcpToDepartment(resolveMcpServers(config.mcp, employee, session.engine, builtin, quiet), department);
  return Object.keys(resolved.mcpServers);
}

/** The fallback chain by its links' names, and whether the session is on one now; null when there is no chain to fall to. */
function fallbackSummary(view: SessionFallbackView): SessionInspector["engine"]["fallback"] {
  const { links, position } = view.chain;
  const chain = links.slice(1).filter((link) => !link.skip).map((link) => link.label);
  if (chain.length === 0 && position === 0) return null;
  return { active: position > 0, chain };
}

export function sessionInspector(session: Session, options: SessionInspectorOptions): SessionInspector {
  const config = options.getConfig();
  const caller = options.resolveCaller();
  const scoped = resolveScopedCaller(caller);
  // A scoped caller sees only its department's Todos: the gate's redactor would hide an id but keep its title.
  const privacy = options.visibility();
  const visible = (item: WorkItem) => privacy.canReadTodo(item.id) && (!scoped || scopeDepartmentOfItem(item, getWorkItem) === scoped.department);
  const employee = session.employee ? options.employee(session.employee) : undefined;
  const terminal = isTerminalSession(session);
  return {
    sessionId: session.id,
    todos: linkedTodos(session, visible),
    engine: {
      engine: session.engine,
      model: session.model ?? null,
      effort: session.effortLevel ?? null,
      fallback: terminal ? null : fallbackSummary(options.fallbackView(session, scoped !== null)),
      profile: session.engine === "claude" ? options.claudeProfile(session) : null,
    },
    attachments: uploadedAttachments(session.id),
    skills: terminal ? [] : sessionSkills(session),
    mcpServers: terminal ? [] : attachedMcpServers(session, config, employee),
    spendUsd: typeof session.totalCost === "number" && Number.isFinite(session.totalCost) ? session.totalCost : null,
    scheduledSends: waitingSends(session.id, caller, privacy),
  };
}

export async function handleSessionInspectorApi(
  _req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  options: SessionInspectorOptions,
): Promise<boolean> {
  if (route.method !== "GET") return false;
  const params = matchRoute("/api/sessions/:id/inspector", route.pathname);
  if (!params) return false;
  const session = getSession(params.id);
  if (!session) {
    notFound(res);
    return true;
  }
  json(res, sessionInspector(session, options));
  return true;
}
