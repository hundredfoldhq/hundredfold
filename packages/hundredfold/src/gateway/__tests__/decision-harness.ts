import { loadMentionHarness, mentionTestHome, sessionHeaders } from "./todo-mentions-harness.js";

/**
 * The decision suites' fixture: the mention harness (real routes, registry and Todo store on a throwaway home) with the
 * helpers a decision needs: an agent session executing a Todo, an ask, an operator answer.
 * Call `decisionTestHome` before anything reads the home.
 */

export { sessionHeaders };

export const decisionTestHome = (prefix = "hundredfold-decisions-") => mentionTestHome(prefix);

export const OPTIONS = [
  { label: "Roll out to everyone", detail: "Fastest, widest blast radius" },
  { label: "Affected tenants first", detail: "Safer, two days slower" },
  { label: "Wait for the next release" },
];

export async function loadDecisionHarness() {
  const h = await loadMentionHarness();
  const db = (await import("../../shared/db.js")).initDb();
  /** One value from SQL (`SELECT COUNT(*)…`), or undefined. */
  const scalar = (sql: string, ...params: unknown[]): unknown => db.prepare(sql).pluck().get(...params);
  const run = (sql: string, ...params: unknown[]): void => { db.prepare(sql).run(...params); };

  /** An open Todo `employee` is executing, with the linked running session doing it. */
  function executingTodo(employee = "alpha", title = "Streaming export") {
    const item = h.store.createWorkItem({ title, assignee: employee, status: "executing" });
    const session = h.executing(item.id, employee);
    return { item, session };
  }

  const ask = (sessionId: string, body: Record<string, unknown> = {}) =>
    h.call("POST", "/api/decisions", { question: "How should the streaming export roll out?", options: OPTIONS, recommended: 2, ...body }, sessionHeaders(sessionId));
  const withdraw = (sessionId: string, id: string) => h.call("POST", `/api/decisions/${id}/withdraw`, {}, sessionHeaders(sessionId));
  const answer = (id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    h.call("POST", `/api/decisions/${id}/answer`, { surface: "chat", ...body }, headers);
  const read = (id: string, headers: Record<string, string> = {}) => h.call("GET", `/api/decisions/${id}`, {}, headers);

  const deliveries = (decisionId: string) =>
    db.prepare("SELECT * FROM callback_deliveries WHERE source_attempt = ?").all(`decision:${decisionId}`) as Array<Record<string, any>>;
  const rowOf = (decisionId: string) => db.prepare("SELECT * FROM decisions WHERE id = ?").get(decisionId) as Record<string, any> | undefined;

  return { ...h, scalar, run, executingTodo, ask, withdraw, answer, read, deliveries, rowOf };
}
