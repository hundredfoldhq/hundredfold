import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { ensureSessionCapability, UNIDENTIFIED_TOOL_CALL_ERROR } from "../../mcp/identity.js";
import type { Engine, HundredfoldConfig } from "../../shared/types.js";

/**
 * `POST /api/compactions` against the REAL gateway API, registry and session
 * outbox (temp HUNDREDFOLD_HOME). The route's own loopback — the compaction turn goes
 * through the ordinary message route, the resume turn through the outbox — is
 * served in-process by routing `fetch` back into handleApiRequest, so what is
 * asserted is what a live gateway would have queued, in the order it queued it.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-self-compaction-routes-home-"));

type Api = typeof import("../api.js");
type Registry = typeof import("../../sessions/registry.js");

let api: Api;
let registry: Registry;
let db: typeof import("../../shared/db.js");

function makeRes() {
  const chunks: Buffer[] = [];
  const cap = {
    status: 0,
    res: {
      writeHead(status: number) {
        cap.status = status;
        return cap.res;
      },
      setHeader() {},
      end(chunk?: string | Buffer) {
        if (chunk) chunks.push(Buffer.from(chunk));
      },
      write(chunk: string | Buffer) {
        chunks.push(Buffer.from(chunk));
        return true;
      },
      headersSent: false,
    } as unknown as ServerResponse,
    get text() {
      return Buffer.concat(chunks).toString("utf-8");
    },
  };
  return cap;
}

const killed: string[] = [];
const queueStub = {
  enqueue: async () => {},
  clearCancelled: () => {},
  clearQueue: () => {},
  pauseQueue: () => {},
  resumeQueue: () => {},
  holdForCallbackDrain: () => {},
  releaseCallbackDrain: () => {},
  hasInFlightItem: () => false,
  getPendingCount: () => 0,
  getTransportState: (_key: string, status: string) => status,
};
const engineStub = {
  name: "stub",
  run: async () => ({ result: "ok" }),
  isAlive: () => true,
  isTurnRunning: () => true,
  kill: (id: string) => { killed.push(id); },
  killAll: () => {},
};
let opencodeMode: "run" | "server" = "server";
const apiCtx = {
  getConfig: () => ({ gateway: {}, engines: { default: "claude", opencode: { mode: opencodeMode } }, sessions: {} }),
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  emit: () => {},
  sessionManager: {
    getEngines: () => new Map([["claude", engineStub], ["opencode", engineStub], ["codex", engineStub]]),
    getEngine: () => engineStub,
    getQueue: () => queueStub,
  },
} as unknown as import("../api.js").ApiContext;

async function request(
  method: string,
  pathAndQuery: string,
  opts: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const raw = opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  const req = Object.assign(Readable.from(raw ? [Buffer.from(raw)] : []), {
    method,
    url: pathAndQuery,
    headers: {
      host: "gateway.test",
      ...(raw ? { "content-type": "application/json" } : {}),
      ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    },
  });
  const cap = makeRes();
  await api.handleApiRequest(req as unknown as Parameters<Api["handleApiRequest"]>[0], cap.res, apiCtx);
  let body: unknown = cap.text;
  try {
    body = JSON.parse(cap.text);
  } catch { /* non-JSON body */ }
  return { status: cap.status, body };
}

/** Every loopback the route makes, in order, and whether to fail it. */
let loopbacks: Array<{ path: string; body: Record<string, unknown> }> = [];
let failLoopback: ((index: number) => boolean) | undefined;

beforeAll(async () => {
  api = await import("../api.js");
  registry = await import("../../sessions/registry.js");
  db = await import("../../shared/db.js");
  // The gateway calling itself: serve it in-process, as the operator-authenticated
  // internal caller a live loopback is.
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    const index = loopbacks.push({ path: url.pathname, body }) - 1;
    if (failLoopback?.(index)) return new Response(JSON.stringify({ error: "simulated" }), { status: 503 });
    const out = await request(init?.method ?? "GET", url.pathname + url.search, {
      headers: { authorization: "Bearer test-token" },
      body,
    });
    return new Response(JSON.stringify(out.body), { status: out.status });
  });
}, 60_000);

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  loopbacks = [];
  failLoopback = undefined;
  opencodeMode = "server";
});

function asSession(sessionId: string): Record<string, string> {
  return {
    "x-hundredfold-tool-call": "hundredfold-mcp",
    "x-hundredfold-caller-session": sessionId,
    "x-hundredfold-session-capability": ensureSessionCapability(sessionId)!,
  };
}

let counter = 0;
function newSession(engine: string, extra: { parentSessionId?: string } = {}): string {
  counter += 1;
  const session = registry.createSession({
    engine,
    source: "web",
    sourceRef: `compaction-${counter}`,
    ...(extra.parentSessionId ? { parentSessionId: extra.parentSessionId } : {}),
  });
  // The caller is mid-turn: that turn is the one asking.
  registry.updateSession(session.id, { status: "running", attemptToken: `attempt-${counter}` } as never);
  return session.id;
}

function queuedPrompts(sessionId: string): string[] {
  return (db.initDb()
    .prepare("SELECT prompt FROM queue_items WHERE session_id = ? AND status = 'pending' ORDER BY position ASC, created_at ASC")
    .all(sessionId) as Array<{ prompt: string }>).map((row) => row.prompt);
}

const HANDOFF = {
  goal: "Ship TASK-1 self-compaction",
  done: "route + tool written",
  next: "run the suites, then open the PR",
  context: "branch feat/self-compaction",
  waitingOn: "session qa-1: review findings",
};

describe("POST /api/compactions — integration against the real routes and outbox", () => {
  it("queues the compaction turn and then the resume turn on the caller's own session, in that order", async () => {
    const me = newSession("claude");
    const res = await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "scheduled", sessionId: me, engine: "claude", resume: "accepted" });

    // Both went through the ordinary message route to the caller itself.
    expect(loopbacks.map((call) => call.path)).toEqual([`/api/sessions/${me}/message`, `/api/sessions/${me}/message`]);
    const prompts = queuedPrompts(me);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toMatch(/^\/compact Self-compaction requested by this session/);
    expect(prompts[0]).toMatch(/Current goal: Ship TASK-1 self-compaction$/);
    expect(prompts[1]).toMatch(/^\[Self-compaction resume\]/);
    expect(prompts[1]).toContain("## Next\nrun the suites, then open the PR");
    expect(prompts[1]).toContain("## Waiting on\nsession qa-1: review findings");

    // Neither is an interrupt: the asking turn keeps running to its end.
    expect(killed).not.toContain(me);
    // Both turns are durable outbox deliveries, accepted: the compaction turn is claimed like the resume turn.
    const delivery = db.initDb()
      .prepare("SELECT status, delivery_kind AS kind FROM callback_deliveries WHERE target_session_id = ?")
      .all(me) as Array<{ status: string; kind: string }>;
    expect(delivery).toEqual([{ status: "accepted", kind: "self-compaction-turn" }, { status: "accepted", kind: "self-compaction-resume" }]);
  });

  it("says 'compacted' only once the compaction has run, never when the turns are merely queued", async () => {
    const { runTurn } = await import("../../sessions/turn/runner.js");
    const { createWebTurnSurface } = await import("../web-turn-surface.js");
    const me = newSession("claude");
    registry.recordEngineSessionId(me, "claude", "claude-thread-1", { model: "opus" });
    const transcript = () => registry.getMessages(me).map((m) => `${m.role}: ${m.content}`);
    const claimsCompacted = (lines: string[]) => lines.filter((line) => /compacted/i.test(line));

    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(202);

    // Scheduled, not run: the transcript says compacting and that a resume is
    // queued — and nothing yet claims the context was compacted.
    const scheduled = transcript();
    expect(scheduled).toEqual([
      "notification: 🗜️ Compacting context — requested by this session",
      "notification: 🗜️ Handoff queued — this session resumes from it once the compaction has finished",
    ]);
    expect(claimsCompacted(scheduled)).toEqual([]);

    // Run the compaction turn itself. While the engine is compacting — the
    // window in which the model still holds its full context — the transcript
    // must still not claim it is done.
    let midCompaction: string[] = [];
    const engine: Engine = {
      name: "claude",
      async run() {
        midCompaction = transcript();
        return { sessionId: "claude-thread-1", result: "", compaction: { preTokens: 531_000, postTokens: 8_800 }, contextTokens: 8_800 };
      },
    };
    const surface = createWebTurnSurface({
      sessionId: me,
      emit: (() => {}) as never,
      connectors: new Map(),
      getConfig: () => ({}) as HundredfoldConfig,
    });
    const started = registry.beginSessionAttempt(me)!;
    await runTurn({
      session: registry.getSession(me)!,
      attemptToken: started.attemptToken!,
      prompt: queuedPrompts(me)[0]!,
      attachments: [],
      config: { gateway: {}, engines: { default: "claude", opencode: { mode: "server" } }, sessions: {} } as unknown as HundredfoldConfig,
      engines: new Map([["claude", engine]]),
      gatewayBootId: "test-boot",
      connectorNames: [],
      channel: "web",
      user: "operator",
    }, surface);

    expect(claimsCompacted(midCompaction)).toEqual([]);
    // After completion the measured notice is the one and only "compacted",
    // and it comes last.
    const finished = transcript();
    expect(claimsCompacted(finished)).toEqual(["notification: 🗜️ Context compacted: 531k tokens → 8.8k tokens."]);
    expect(finished.at(-1)).toBe("notification: 🗜️ Context compacted: 531k tokens → 8.8k tokens.");
    expect(finished.slice(0, scheduled.length)).toEqual(scheduled);
  });

  it("allows one compaction per cooldown window, so a second call in the same turn is refused", async () => {
    const me = newSession("claude");
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(202);
    const again = await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(again.status).toBe(429);
    expect((again.body as { error: string }).error).toMatch(/was compacted, or a compaction was requested, at \S+; the next is allowed from \S+\.$/);
    expect(queuedPrompts(me)).toHaveLength(2);
  });

  it("does not claim the session asked for the earlier compaction, which an operator's meter may have made", async () => {
    const me = newSession("claude");
    registry.claimSelfCompaction(me, Date.now(), 600_000);
    const res = await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(res.status).toBe(429);
    const { error } = res.body as { error: string };
    expect(error).toMatch(/was compacted, or a compaction was requested, at/);
    expect(error).not.toMatch(/already requested|already scheduled|end your turn/i);
    expect(queuedPrompts(me)).toEqual([]);
  });

  it("suppresses the parent callback for the turn that asked, when the caller is a child", async () => {
    const parent = newSession("claude");
    const child = newSession("claude", { parentSessionId: parent });
    expect((await request("POST", "/api/compactions", { headers: asSession(child), body: HANDOFF })).status).toBe(202);
    const session = registry.getSession(child)!;
    expect(session.transportMeta?.reportedToParentAttempt).toBe(session.attemptToken);
  });

  it("does not mark a session with no parent", async () => {
    const me = newSession("claude");
    await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(registry.getSession(me)!.transportMeta?.reportedToParentAttempt).toBeUndefined();
  });

  it("schedules nothing, and gives the claim back, when the compaction turn cannot be queued", async () => {
    const me = newSession("claude");
    failLoopback = (index) => index === 0;
    const res = await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(res.status).toBe(502);
    expect((res.body as { error: string }).error).toMatch(/nothing was scheduled/);
    expect(queuedPrompts(me)).toEqual([]);
    // Released: an immediate retry is not caught by the cooldown.
    failLoopback = undefined;
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(202);
  });

  it("stamps the pause at the claim, once the compaction is queued, and only then", async () => {
    const me = newSession("claude");
    const pausedAt = () => registry.getSession(me)!.transportMeta?.pausedAt;

    failLoopback = (index) => index === 0;
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(502);
    expect(pausedAt()).toBeUndefined();

    failLoopback = undefined;
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(202);
    const claimedAt = registry.getSession(me)!.transportMeta?.selfCompactionAt as number;
    expect(pausedAt()).toEqual({ at: new Date(claimedAt).toISOString(), kind: "compaction" });

    // A refused repeat leaves the first pause as it was.
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(429);
    expect(pausedAt()).toEqual({ at: new Date(claimedAt).toISOString(), kind: "compaction" });
  });

  it("leaves no pause behind when messages are already queued", async () => {
    const me = newSession("claude");
    await request("POST", `/api/sessions/${me}/message`, { headers: { authorization: "Bearer test-token" }, body: { message: "child says hi", role: "notification" } });
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(409);
    expect(registry.getSession(me)!.transportMeta?.pausedAt).toBeUndefined();
  });

  it("keeps the resume turn durable when its first delivery attempt fails", async () => {
    const me = newSession("claude");
    failLoopback = (index) => index === 1;
    const res = await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ resume: "retrying" });
    // Compaction queued; the resume is pending in the outbox, which can only
    // land it after the compaction turn, never ahead of it.
    expect(queuedPrompts(me)).toHaveLength(1);
    const pending = db.initDb()
      .prepare("SELECT status FROM callback_deliveries WHERE target_session_id = ?")
      .all(me) as Array<{ status: string }>;
    // The compaction turn was accepted; only the resume waits in the outbox.
    expect(pending).toEqual([{ status: "accepted" }, { status: "pending" }]);
  });

  it("refuses while messages are already queued, so no turn can run between the handoff and the compaction", async () => {
    const me = newSession("claude");
    // A child's reply that reached the session while the asking turn ran.
    const queued = await request("POST", `/api/sessions/${me}/message`, {
      headers: { authorization: "Bearer test-token" },
      body: { message: "child says: review found 3 bugs", role: "notification" },
    });
    expect(queued.status).toBe(200);
    const refused = await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF });
    expect(refused.status).toBe(409);
    expect((refused.body as { error: string }).error).toMatch(/1 message is already queued.*handle what is queued/);
    // Nothing added behind it, and the claim was given back.
    expect(queuedPrompts(me)).toEqual(["child says: review found 3 bugs"]);
    db.initDb().prepare("UPDATE queue_items SET status = 'completed' WHERE session_id = ?").run(me);
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(202);
  });

  it("drives opencode only in server mode, and refuses engines with no native compaction", async () => {
    const oc = newSession("opencode");
    opencodeMode = "run";
    const refused = await request("POST", "/api/compactions", { headers: asSession(oc), body: HANDOFF });
    expect(refused.status).toBe(409);
    expect((refused.body as { error: string }).error).toMatch(/server mode/);
    opencodeMode = "server";
    expect((await request("POST", "/api/compactions", { headers: asSession(oc), body: HANDOFF })).status).toBe(202);

    const codex = newSession("codex");
    const unsupported = await request("POST", "/api/compactions", { headers: asSession(codex), body: HANDOFF });
    expect(unsupported.status).toBe(409);
    expect(loopbacks.filter((call) => call.path.includes(codex))).toEqual([]);
  });

  it("rejects an incomplete handoff before claiming anything", async () => {
    const me = newSession("claude");
    const res = await request("POST", "/api/compactions", { headers: asSession(me), body: { goal: "g", done: "d" } });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toMatch(/next is required/);
    expect((await request("POST", "/api/compactions", { headers: asSession(me), body: HANDOFF })).status).toBe(202);
  });

  it("refuses a caller with no bound session identity, and the operator", async () => {
    const anonymous = await request("POST", "/api/compactions", { headers: { "x-hundredfold-tool-call": "hundredfold-mcp" }, body: HANDOFF });
    expect(anonymous.status).toBe(403);
    expect((anonymous.body as { error: string }).error).toBe(UNIDENTIFIED_TOOL_CALL_ERROR);
    const operator = await request("POST", "/api/compactions", { headers: { authorization: "Bearer test-token" }, body: HANDOFF });
    expect(operator.status).toBe(403);
    expect(loopbacks).toEqual([]);
  });
});
