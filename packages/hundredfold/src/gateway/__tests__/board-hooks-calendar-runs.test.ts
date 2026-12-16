import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE, ensureSessionCapability } from "../../mcp/identity.js";

/**
 * The Hooks page's run log holds both kinds of run, Todo events and calendar events, in one list through the real
 * HTTP handler: in time order, paged across both tables, with the existing filters, and showing of a member's
 * calendar no more than its hook was told (C41).
 */

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-hook-history-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

type Api = typeof import("../api.js");
let api: Api;
let reg: typeof import("../../sessions/registry.js");
let todoRuns: typeof import("../../board-hooks/run-store.js");
let calRuns: typeof import("../../calendar/hooks/run-store.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

const apiCtx = {
  getConfig: () => ({ gateway: {}, engines: { default: "claude", claude: { bin: "claude", model: "opus" } }, sessions: {}, hooks: [] }),
  connectors: new Map(), startTime: Date.now(), gatewayAuthToken: "test-token", emit: () => undefined,
  sessionManager: { getEngines: () => new Map(), getEngine: () => undefined, getQueue: () => ({}) },
} as unknown as import("../api.js").ApiContext;

function call(urlPath: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const req = Object.assign(Readable.from([]), {
    method: "GET", url: urlPath, headers: { host: "localhost", authorization: "Bearer test-token", ...headers },
  });
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(s: number) { status = s; return this; },
    setHeader() { return this; },
    end(buf?: Buffer | string) { if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf)); },
  } as unknown as ServerResponse;
  return api.handleApiRequest(req as never, res, apiCtx).then(() => ({ status, body: JSON.parse(Buffer.concat(chunks).toString("utf-8")) }));
}

const T0 = Date.now() - 3_600_000;
const todoRun = (hook: string, at: number, status: "ok" | "error" = "ok") => todoRuns.insertRun({
  fireId: "f", hook, event: "todo.created", eventId: "e", todoId: "T-1", action: "command", status, payload: { title: "a private title" }, chain: [],
}, at);
const calendarRun = (hook: string, at: number, extra: { owner?: string; status?: "ok" | "error" | "suppressed"; error?: string } = {}) => {
  const id = calRuns.newRunId();
  calRuns.insertRun({
    id, hookId: hook, event: "calendar.busy_changed", owner: extra.owner ?? "@operator", payloadDigest: "digest", action: "command",
    status: extra.status ?? "ok", chain: [], error: extra.error,
  }, at);
  return id;
};
const ids = async (query = "") => (await call(`/api/hooks/runs${query}`)).body.runs.map((run: { id: string }) => run.id);

beforeAll(async () => {
  api = await import("../api.js");
  reg = await import("../../sessions/registry.js");
  todoRuns = await import("../../board-hooks/run-store.js");
  calRuns = await import("../../calendar/hooks/run-store.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);
beforeEach(() => {
  db.prepare("DELETE FROM board_hook_runs").run();
  db.prepare("DELETE FROM calendar_hook_runs").run();
});
afterAll(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

describe("the run log across both tables", () => {
  it("lists both kinds in time order, each saying which it is", async () => {
    const a = todoRun("h", T0 + 1000);
    const b = calendarRun("h", T0 + 2000);
    const c = todoRun("h", T0 + 3000);
    const d = calendarRun("h", T0 + 4000);
    const { runs } = (await call("/api/hooks/runs")).body;
    expect(runs.map((run: { id: string }) => run.id)).toEqual([d, c, b, a]);
    expect(runs.map((run: { kind: string }) => run.kind)).toEqual(["calendar", "todo", "calendar", "todo"]);
    expect(runs[0]).toMatchObject({ owner: "@operator", todoId: "", sessionId: null });
    expect(runs[0]).not.toHaveProperty("payload");
  });

  it("pages across both without skipping or repeating, equal times included", async () => {
    const all: string[] = [];
    // Five runs at one instant in each table, and some before and after.
    for (let i = 0; i < 5; i += 1) { all.push(todoRun("h", T0 + 5000)); all.push(calendarRun("h", T0 + 5000)); }
    all.push(todoRun("h", T0 + 9000), calendarRun("h", T0 + 1000));
    const seen: string[] = [];
    let before = "";
    for (let guard = 0; guard < 20; guard += 1) {
      const page = (await call(`/api/hooks/runs?limit=3${before ? `&before=${before}` : ""}`)).body;
      seen.push(...page.runs.map((run: { id: string }) => run.id));
      if (!page.nextBefore) break;
      before = page.nextBefore;
    }
    expect(seen).toHaveLength(12);
    expect(new Set(seen)).toEqual(new Set(all));
  });

  it("keeps its place when runs are added between pages", async () => {
    for (let i = 0; i < 4; i += 1) { todoRun("h", T0 + i * 1000); calendarRun("h", T0 + i * 1000 + 500); }
    const first = (await call("/api/hooks/runs?limit=3")).body;
    const added = [calendarRun("h", Date.now()), todoRun("h", Date.now())];
    const second = (await call(`/api/hooks/runs?limit=100&before=${first.nextBefore}`)).body;
    const seen = [...first.runs, ...second.runs].map((run: { id: string }) => run.id);
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
    expect(seen).not.toContain(added[0]);
    expect(seen).not.toContain(added[1]);
  });

  it("filters by hook and status across both, and by Todo only on a Todo's runs", async () => {
    const a = todoRun("one", T0 + 1000);
    const b = calendarRun("one", T0 + 2000);
    calendarRun("two", T0 + 3000);
    const e = calendarRun("one", T0 + 4000, { status: "error", error: "boom" });
    expect(await ids("?hook=one")).toEqual([e, b, a]);
    expect(await ids("?hook=one&status=error")).toEqual([e]);
    expect(await ids("?todo=T-1")).toEqual([a]);
  });

  it("reads one calendar run, with no payload because none is kept", async () => {
    const id = calendarRun("h", T0);
    const { status, body } = await call(`/api/hooks/runs/${id}`);
    expect(status).toBe(200);
    expect(body.run).toMatchObject({ kind: "calendar", id, hook: "h", payload: null, output: null });
    expect(JSON.stringify(body)).not.toContain("digest");
  });
});

describe("a member's calendar in the run log (C41)", () => {
  const SECRET = "Dentist for Alice, 14:00";

  it("shows whose calendar, which event and the hook, and none of what a failure said", async () => {
    const member = calendarRun("h", T0, { owner: "user:ghost", status: "error", error: SECRET });
    const own = calendarRun("h", T0 + 1000, { owner: "@operator", status: "error", error: "exit 2" });
    const { runs } = (await call("/api/hooks/runs")).body;
    const mine = runs.find((run: { id: string }) => run.id === member);
    expect(mine).toMatchObject({ owner: "user:ghost", event: "calendar.busy_changed" });
    expect(JSON.stringify(runs)).not.toContain(SECRET);
    expect(runs.find((run: { id: string }) => run.id === own).error).toBe("exit 2");
    const detail = (await call(`/api/hooks/runs/${member}`)).body;
    expect(JSON.stringify(detail)).not.toContain(SECRET);
    expect(detail.run.payload).toBeNull();
  });

  it("treats a live member as a member and an instance owner's own calendar as the operator's", async () => {
    const stamp = "2027-01-01T00:00:00.000Z";
    const add = db.prepare("INSERT OR IGNORE INTO users (id, email, display_name, instance_role, status, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, 'active', ?, '@operator', ?)");
    add.run("live-member", "member@example.com", "Member", "member", stamp, stamp);
    add.run("live-owner", "owner@example.com", "Owner", "owner", stamp, stamp);
    const member = calendarRun("h", T0, { owner: "user:live-member", status: "error", error: SECRET });
    const owner = calendarRun("h", T0 + 1000, { owner: "user:live-owner", status: "error", error: "exit 3" });
    const { runs } = (await call("/api/hooks/runs")).body;
    expect(runs.find((run: { id: string }) => run.id === member).error).not.toContain("Dentist");
    expect(runs.find((run: { id: string }) => run.id === owner).error).toBe("exit 3");
    expect(JSON.stringify((await call(`/api/hooks/runs/${member}`)).body)).not.toContain(SECRET);
  });

  it("is refused to an employee's session, on the list and on one run", async () => {
    const id = calendarRun("h", T0, { owner: "user:ghost" });
    const session = reg.createSession({ engine: "claude", source: "web", sourceRef: "web:x:hooks", employee: "x" });
    const headers = {
      [CALLER_SESSION_HEADER]: session.id,
      [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(session.id),
      [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    };
    expect((await call("/api/hooks/runs", headers)).status).toBe(403);
    expect((await call(`/api/hooks/runs/${id}`, headers)).status).toBe(403);
  });
});
