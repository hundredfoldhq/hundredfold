import type { Database as DatabaseType } from "better-sqlite3";
import { orgRegistry } from "../gateway/org-registry.js";
import { json, notFound } from "../gateway/route-helpers.js";
import { chatStopOf } from "../sessions/held/member-chat-stops.js";
import { chatPersonOf, chatSessionsOf } from "../sessions/held/member-chats.js";
import { monthOfPerson } from "../sessions/held/allowance-month.js";
import { getSession } from "../sessions/registry.js";
import type { HundredfoldConfig, Session } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import type { AccountRouteContext } from "./routes-common.js";

/**
 * What an owner sees and does of a board member's own employees' chats (call C97), on the member's page in People:
 *
 *   GET  /api/people/:id/employee-chats                 each employee (name, engine, model, how many chats, when last used, whether one runs, what
 *                                                       the month cost, and how many holds failed) and each chat (when, running or not, what it
 *                                                       cost, whether its hold failed, who stopped it)
 *   POST /api/people/:id/employee-chats/stop            stop every chat of theirs that runs or has a message waiting
 *   POST /api/people/:id/employee-chats/:chat/stop      stop that one
 *
 * Each entry is a chat, or the work on a Todo, which the same employees do under the same hold: it says which, and for the work the Todo's
 * id and never its title. The counts are split the same way. Every owner sees the same, since this is the company's money and machine. Never what is said in a chat, its title, the employee's
 * persona or which personal Todo it is about: none of them is read here. Behind the operator's gate with the rest of `/api/people`.
 */

const configOf = (ctx: AccountRouteContext): HundredfoldConfig => (ctx.deps.getConfig?.() ?? {}) as HundredfoldConfig;

interface ChatRow {
  id: string; employee: string; engine: string; model: string | null; status: string; lastActivity: string; createdAt: string;
  archived: number; closedAt: string | null; closedReason: string | null; todoId: string | null;
}

/** The chats of this person, newest use first. Only what an owner may be told: no title, no word. */
function rowsOf(db: DatabaseType, person: string): ChatRow[] {
  return db.prepare(`
    SELECT s.id, s.employee, s.engine, s.model, s.status, s.last_activity AS lastActivity, s.created_at AS createdAt,
           s.archived_at IS NOT NULL AS archived, h.closed_at AS closedAt, h.closed_reason AS closedReason,
           s.work_item_id AS todoId
    FROM sessions s JOIN held_sessions h ON h.session_id = s.id
    WHERE h.person = ? AND h.toolset = 'held-chat' AND s.employee IS NOT NULL
    ORDER BY s.last_activity DESC, s.id DESC
  `).all(person) as ChatRow[];
}

/** What each chat cost this month, by the turn ledger. */
function costsOf(db: DatabaseType, ids: readonly string[], since: string): Map<string, number> {
  if (ids.length === 0) return new Map();
  const rows = db.prepare("SELECT session_id AS id, SUM(cost) AS cost FROM turn_usage WHERE at_ms >= ? AND session_id IN (SELECT value FROM json_each(?)) GROUP BY session_id")
    .all(Date.parse(since), JSON.stringify(ids)) as Array<{ id: string; cost: number | null }>;
  return new Map(rows.map((row) => [row.id, row.cost ?? 0]));
}

const running = (row: Pick<ChatRow, "status">): boolean => row.status === "running" || row.status === "waiting";

/** A hold that failed is one closed for a reason of the gateway's own, which names what was found and never what was said. */
const holdFailed = (row: ChatRow): boolean => row.closedAt !== null && row.closedReason !== "deleted";

function chatView(row: ChatRow, db: DatabaseType, costUsd: number): Record<string, unknown> {
  const stop = chatStopOf(db, row.id);
  return {
    id: row.id, kind: row.todoId ? "todo-work" : "chat", ...(row.todoId ? { todoId: row.todoId } : {}), employee: row.employee, lastUsed: row.lastActivity, createdAt: row.createdAt, running: running(row), archived: row.archived === 1, costUsd,
    hold: holdFailed(row) ? { failed: true, reason: row.closedReason, at: row.closedAt } : null,
    stopped: stop ? { by: stop.by, reason: stop.reason, at: stop.at } : null,
  };
}

/** The employee as its file says now: undefined once it is gone, and then what its chats say of the engine and the model. */
function whoOf(name: string, mine: readonly ChatRow[], config: HundredfoldConfig): { displayName: string; engine: string | null; model: string | null; removed: boolean } {
  const employee = orgRegistry(config).get(name);
  const [engine, model] = employee ? [employee.engine, employee.model] : [mine[0]?.engine, mine[0]?.model];
  return { displayName: employee?.displayName ?? name, engine: engine ?? null, model: model ?? null, removed: !employee };
}

function employeeView(name: string, rows: readonly ChatRow[], costs: ReadonlyMap<string, number>, config: HundredfoldConfig): Record<string, unknown> {
  const mine = rows.filter((row) => row.employee === name);
  return {
    name, ...whoOf(name, mine, config),
    chats: mine.filter((row) => !row.todoId).length, todoWork: mine.filter((row) => row.todoId).length, lastUsed: mine[0]?.lastActivity ?? null, running: mine.some(running),
    costUsd: mine.reduce((sum, row) => sum + (costs.get(row.id) ?? 0), 0), holdFailures: mine.filter(holdFailed).length,
  };
}

export function showChats(ctx: AccountRouteContext, params: Record<string, string>): void {
  const db = ctx.rt.getDb();
  const person = memberIdentity(params.id!);
  const config = configOf(ctx);
  const month = monthOfPerson(db, config, person, ctx.rt.now());
  const rows = rowsOf(db, person);
  const costs = costsOf(db, rows.map((row) => row.id), month.since);
  const names = [...new Set(rows.map((row) => row.employee))];
  json(ctx.res, {
    person, since: month.since, startsAgain: month.startsAgain,
    employees: names.map((name) => employeeView(name, rows, costs, config)),
    chats: rows.map((row) => chatView(row, db, costs.get(row.id) ?? 0)),
  });
}

/** Whether a turn runs or waits for this session, or a word waits to be run: the only thing an owner's stop is for. */
const busy = (db: DatabaseType, session: Session): boolean =>
  running(session) || db.prepare("SELECT 1 FROM queue_items WHERE session_id = ? AND status = 'pending'").pluck().get(session.id) === 1;

/** Stops those of these chats that are busy, and says how many. Each is told to the member as stopped by an owner; the rest are left as they are. */
function stopSessions(ctx: AccountRouteContext, sessions: readonly Session[]): number {
  const hands = ctx.deps.memberChats?.();
  if (!hands) return 0;
  const db = ctx.rt.getDb();
  const toStop = sessions.filter((session) => busy(db, session));
  for (const session of toStop) hands.stop(session, "owner", "stopped");
  return toStop.length;
}

export function stopChat(ctx: AccountRouteContext, params: Record<string, string>): void {
  const db = ctx.rt.getDb();
  const chat = chatPersonOf(db, params.chat ?? "") === memberIdentity(params.id!) ? getSession(params.chat!) : undefined;
  if (!chat) return notFound(ctx.res);
  // A chat with nothing running and nothing waiting is left as it is: nothing is recorded and the member is told nothing.
  const stopped = stopSessions(ctx, [chat]) === 1;
  json(ctx.res, { status: stopped ? "stopped" : "nothing-running", id: chat.id, wasStopped: stopped });
}

export function stopAllChats(ctx: AccountRouteContext, params: Record<string, string>): void {
  const db = ctx.rt.getDb();
  const sessions = chatSessionsOf(db, [memberIdentity(params.id!)]).flatMap((id) => getSession(id) ?? []);
  json(ctx.res, { status: "stopped", stopped: stopSessions(ctx, sessions) });
}
