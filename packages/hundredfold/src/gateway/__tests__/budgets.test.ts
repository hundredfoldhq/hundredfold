import { describe, it, expect, beforeAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";

/** The calendar-month per-employee spend cap was enforced only on the connector path, so
 *  dashboard chats, delegations, workflow node runs and MCP-spawned sessions (all of which dispatch
 *  through runWebSession) ran uncapped. Pins the evaluator boundary and the web/API block. */

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-budgets-"));
process.env.HUNDREDFOLD_HOME = tmpHome;
fs.mkdirSync(path.join(tmpHome, "org"), { recursive: true });
for (const n of ["over-cap", "under-cap"]) fs.writeFileSync(path.join(tmpHome, "org", `${n}.yaml`), `name: ${n}\nengine: codex\nmodel: gpt-5.5\npersona: Budget fixture\n`);
const dbModule = await import("../../shared/db.js");
const engineRuns: string[] = [];
const engineStub = { name: "stub", run: async (o: { sessionId?: string }) => { engineRuns.push(String(o.sessionId)); return { result: "ok" }; }, isAlive: () => false, kill: () => {}, killAll: () => {} };
const queueStub = { enqueue: async (_k: string, fn: () => Promise<void>) => { await fn(); }, clearCancelled: () => {}, clearQueue: () => {}, pauseQueue: () => {}, resumeQueue: () => {}, getPendingCount: () => 0, getRowlessWaitingCount: () => 0, getTransportState: (_k: string, s: string) => s };
const apiCtx = {
  getConfig: () => ({ gateway: {}, sessions: {}, engines: { default: "codex", codex: { bin: "codex", model: "gpt-5.5" } }, budgets: { employees: { "over-cap": 10, "under-cap": 10 } } }),
  connectors: new Map(), startTime: Date.now(), gatewayAuthToken: "test-token", emit: () => {},
  sessionManager: { getEngines: () => new Map(), getEngine: () => engineStub, getQueue: () => queueStub },
} as unknown as import("../api.js").ApiContext;
let api: typeof import("../api.js"), reg: typeof import("../../sessions/registry.js"), budgets: typeof import("../budgets.js");
beforeAll(async () => {
  [api, reg, budgets] = await Promise.all([import("../api.js"), import("../../sessions/registry.js"), import("../budgets.js")]);
  dbModule.initDb();
}, 60_000);
/** A session row for `employee`, created at `createdAt`. */
function seedSession(id: string, employee: string, createdAt: Date): string {
  const at = createdAt.toISOString();
  dbModule.initDb().prepare("INSERT INTO sessions (id, engine, source, source_ref, employee, created_at, last_activity) VALUES (?, 'codex', 'web', 'seed', ?, ?, ?)").run(id, employee, at, at);
  return id;
}
/** Bank spend for `employee` now, the way a settled turn does: on the session and in the usage ledger. */
function seedSpend(employee: string, cost: number, session = seedSession(`seed-${employee}`, employee, new Date()), unpricedTurns?: number) {
  reg.recordTurnAccounting(session, { cost, numTurns: 1, ...(unpricedTurns === undefined ? {} : { unpricedTurns }) });
}
/** Move everything a session's turns recorded back to `monthsAgo` months before now (the same day of the month, 12:00). */
function ageTurns(session: string, monthsAgo: number) {
  const now = new Date();
  const then = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1, 12).getTime();
  dbModule.initDb().prepare("UPDATE turn_usage SET at_ms = ? WHERE session_id = ?").run(then, session);
}
const lastMonth = () => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() - 1, 15, 12); };
/** The blocked-turn surface: an ⛔ assistant message on the session. */
const blocked = (id: string) => reg.getMessages(id).some((m) => m.content.startsWith("⛔"));
/** POST /api/sessions, then wait for the fire-and-forget turn to settle either way. */
async function spawn(employee: string): Promise<string> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ prompt: "probe", employee }))]),
    { method: "POST", url: "/api/sessions", headers: { host: "localhost", "content-type": "application/json", authorization: "Bearer test-token" } });
  let body = "";
  const res = { writeHead() { return this; }, setHeader() { return this; }, end(b?: Buffer | string) { if (b) body += b.toString(); } } as unknown as ServerResponse;
  await api.handleApiRequest(req as never, res, apiCtx);
  const id = JSON.parse(body).id as string;
  for (let i = 0; i < 300 && !engineRuns.includes(id) && !blocked(id); i++) await new Promise((r) => setTimeout(r, 10));
  return id;
}

describe("employee spend caps", () => {
  it("isBudgetExhausted blocks at the limit, allows under it, ignores uncapped employees", () => {
    seedSpend("boundary", 10);
    expect(budgets.isBudgetExhausted("boundary", { boundary: 10 })).toBe(true);
    expect(budgets.isBudgetExhausted("boundary", { boundary: 10.01 })).toBe(false);
    expect(budgets.isBudgetExhausted("boundary", undefined)).toBe(false);
    expect(budgets.isBudgetExhausted("boundary", { other: 1 })).toBe(false);
    expect(budgets.isBudgetExhausted("boundary", { boundary: 0 })).toBe(false);
  });

  it("counts this month's turns on a chat that began in an earlier month", () => {
    const old = seedSession("old-chat", "long-chat", lastMonth());
    seedSpend("long-chat", 12, old);
    expect(budgets.isBudgetExhausted("long-chat", { "long-chat": 10 })).toBe(true);
  });

  it("does not count last month's turns, even on a chat that began this month", () => {
    const chat = seedSession("fresh-chat", "last-month-spender", new Date());
    seedSpend("last-month-spender", 12, chat);
    ageTurns(chat, 1);
    expect(budgets.isBudgetExhausted("last-month-spender", { "last-month-spender": 10 })).toBe(false);
    seedSpend("last-month-spender", 3, chat);
    expect(budgets.isBudgetExhausted("last-month-spender", { "last-month-spender": 10 })).toBe(false);
    expect(budgets.isBudgetExhausted("last-month-spender", { "last-month-spender": 3 })).toBe(true);
  });

  it("does not forget what a deleted chat spent", () => {
    const chat = seedSession("doomed-chat", "deleter", new Date());
    seedSpend("deleter", 12, chat);
    expect(budgets.isBudgetExhausted("deleter", { deleter: 10 })).toBe(true);
    dbModule.initDb().prepare("DELETE FROM sessions WHERE id = ?").run(chat);
    expect(budgets.isBudgetExhausted("deleter", { deleter: 10 })).toBe(true);
  });

  it("counts only the employee's own turns", () => {
    seedSpend("someone-else", 50);
    expect(budgets.isBudgetExhausted("bystander", { bystander: 10 })).toBe(false);
  });

  it("says once that a capped employee has turns the cap cannot count", async () => {
    const { logger } = await import("../../shared/logger.js");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      seedSpend("part-known", 1, undefined, 3);
      expect(budgets.isBudgetExhausted("part-known", { "part-known": 10 })).toBe(false);
      budgets.isBudgetExhausted("part-known", { "part-known": 10 });
      const named = warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('"part-known"'));
      expect(named).toEqual([expect.stringMatching(/3 turn\(s\).*no known cost/)]);
    } finally {
      warn.mockRestore();
    }
  });

  it("names a turn with no cost at all, and not one from an earlier month", async () => {
    const { logger } = await import("../../shared/logger.js");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const chat = seedSession("unpriced-chat", "unpriced", lastMonth());
      reg.recordTurnAccounting(chat, { numTurns: 1 }, { receipt: true });
      expect(budgets.isBudgetExhausted("unpriced", { unpriced: 10 })).toBe(false);
      const old = seedSession("unpriced-old", "unpriced-old", new Date());
      reg.recordTurnAccounting(old, { numTurns: 2 }, { receipt: true });
      ageTurns(old, 1);
      expect(budgets.isBudgetExhausted("unpriced-old", { "unpriced-old": 10 })).toBe(false);
      const named = (who: string) => warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes(`"${who}"`));
      expect(named("unpriced")).toEqual([expect.stringMatching(/1 turn\(s\).*no known cost/)]);
      expect(named("unpriced-old")).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("runWebSession blocks an over-budget employee before the engine runs", async () => {
    seedSpend("over-cap", 12);
    const id = await spawn("over-cap");
    expect(engineRuns).not.toContain(id);
    expect(blocked(id)).toBe(true);
    expect(reg.getSession(id)?.status).toBe("error");
  });

  it("runWebSession runs an under-budget employee", async () => {
    seedSpend("under-cap", 1);
    const id = await spawn("under-cap");
    expect(engineRuns).toContain(id);
  });
});
