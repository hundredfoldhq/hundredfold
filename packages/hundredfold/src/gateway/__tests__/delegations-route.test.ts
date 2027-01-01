import { describe, it, expect, beforeAll, afterAll, vi, type Mock } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import {
  ACTIVITY_OPERATION_HEADER,
  ACTIVITY_TOOL_HEADER,
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  ensureSessionCapability,
} from "../../mcp/identity.js";

// linkSession is wrapped in a passthrough spy so the codex-review finding-1
// regression can inject a failure BETWEEN spawn and link (crash-window proof).
// All other tests hit the real implementation through the spy.
vi.mock("../../work-items/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../work-items/store.js")>();
  return { ...actual, linkSession: vi.fn(actual.linkSession) };
});

/**
 * GRS-017d — POST /api/delegations, the delegation transaction.
 *
 * Route-level suite driving the REAL handleApiRequest + registry + work-item
 * store (temp HUNDREDFOLD_HOME; engine dispatch stubbed — GRS-015 pattern). What it
 * pins, mirroring the GRS-003b-2b cron-bridge suite:
 *
 *   1. THE TRANSACTION: one call mints the work item, spawns the child session,
 *      and links the two — in-process, never 3 composed HTTP calls, so there is
 *      no client-side partial-failure window.
 *   2. MINT-BEFORE-SPAWN: a spawn failure (engine unavailable) leaves the
 *      durable `open` intent with zero linked sessions and NO session row — a
 *      recoverable record, never an orphaned session without intent.
 *   3. VALIDATION-BEFORE-MINT: a 400 (bad params, unknown employee, bad model)
 *      mints nothing — garbage requests must not litter the work-item table.
 *   4. IDENTITY: caller-parented via x-hundredfold-caller-session; marker-without-
 *      identity fails CLOSED (403, codex finding 2); operator (no headers)
 *      delegates parentless; explicit body.parentSessionId wins.
 */

// Isolated home for registry DB + org dir. Set BEFORE the dynamic api import.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-delegations-route-"));
process.env.HUNDREDFOLD_HOME = tmpHome;
const dbModule = await import("../../shared/db.js");

// A real employee for the employee-path assertions (scanOrg requires name+persona).
fs.mkdirSync(path.join(tmpHome, "org"), { recursive: true });
fs.writeFileSync(
  path.join(tmpHome, "org", "qa-emp.yaml"),
  ["name: qa-emp", "displayName: QA Agent", "department: qa", "rank: employee", "reportsTo: qa-manager", "engine: codex", "model: gpt-5.5", "persona: QA agent for route tests", ""].join("\n"),
);
fs.writeFileSync(
  path.join(tmpHome, "org", "qa-manager.yaml"),
  ["name: qa-manager", "displayName: QA Manager", "department: qa", "rank: manager", "reportsTo: org-root", "engine: codex", "model: gpt-5.5", "persona: QA manager for route tests", ""].join("\n"),
);
fs.writeFileSync(
  path.join(tmpHome, "org", "org-root.yaml"),
  ["name: org-root", "displayName: Org Root", "department: operations", "rank: executive", "engine: codex", "model: gpt-5.5", "persona: Root coordinator for route tests", ""].join("\n"),
);
// GRS-017f: an employee whose CONFIGURED model this gateway doesn't register
// (only gpt-5.5 is known for codex here) — the misconfig the clear error targets.
fs.writeFileSync(
  path.join(tmpHome, "org", "stale-emp.yaml"),
  ["name: stale-emp", "department: qa", "engine: codex", "model: legacy-sonnet", "persona: agent pinned to an unregistered model", ""].join("\n"),
);
fs.writeFileSync(
  path.join(tmpHome, "org", "codex-model-emp.yaml"),
  ["name: codex-model-emp", "department: platform", "engine: codex", "model: gpt-5.6-sol", "persona: Agent pinned to a Codex-only model", ""].join("\n"),
);

type Api = typeof import("../api.js");
type Reg = typeof import("../../sessions/registry.js");
type Store = typeof import("../../work-items/store.js");
let api: Api;
let reg: Reg;
let store: Store;
const processFetch = globalThis.fetch;
const routeFetchStub = vi.fn().mockResolvedValue({ ok: true });

function makeRes() {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(s: number) {
      status = s;
      return this;
    },
    setHeader() {
      return this;
    },
    end(buf?: Buffer | string) {
      if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    },
  } as unknown as ServerResponse;
  return {
    res,
    get status() {
      return status;
    },
    get body() {
      const raw = Buffer.concat(chunks).toString("utf-8");
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    },
  };
}

// Engine availability is a per-test switch: flipping it OFF is the spawn-failure
// injection the mint-before-spawn ordering test needs.
let engineAvailable = true;
// Every engine.run invocation is captured so tests can assert what the web
// dispatch path actually hands the engine (the identity-stamped resolvedMcp).
const engineRuns: Array<Record<string, unknown>> = [];
const emittedEvents: Array<{ event: string; payload: any }> = [];
const engineStub = {
  name: "stub",
  run: async (opts: Record<string, unknown>) => {
    // Snapshot the DB link AT TURN START — the codex finding-1 pin: the work
    // item ↔ session link must already be durable when the worker runs.
    const row = dbModule
      .initDb()
      .prepare("SELECT work_item_id FROM sessions WHERE id = ?")
      .get(String(opts.sessionId)) as { work_item_id: string | null } | undefined;
    engineRuns.push({ ...opts, workItemIdAtRunStart: row?.work_item_id ?? null });
    return { result: "ok" };
  },
  isAlive: () => false,
  kill: () => {},
  killAll: () => {},
};
const queueStub = {
  // Unlike the 017a harness (which never runs enqueued turns), this suite
  // EXECUTES them: the identity-seam tests must observe what runWebSession
  // hands engine.run. The engine itself is still the stub above.
  enqueue: async (_key: string, fn: () => Promise<void>) => {
    await fn();
  },
  clearCancelled: () => {},
  clearQueue: () => {},
  pauseQueue: () => {},
  resumeQueue: () => {},
  getPendingCount: () => 0, getRowlessWaitingCount: () => 0,
  getTransportState: (_key: string, status: string) => status,
};
const apiCtx = {
  // mcp.gateway enabled so the dispatch path resolves the builtin hundredfold server —
  // the identity-seam test below asserts the session id is stamped onto it. The
  // codex engine mapping must exist for runWebSession to reach engine.run.
  getConfig: () => ({
    hundredfold: { mcpServerName: "hundredfold" }, // a new instance records the built-in server's name
    gateway: {},
    engines: {
      default: "claude",
      claude: { bin: "claude", model: "opus" },
      codex: { bin: "codex", model: "gpt-5.5" },
    },
    models: {
      claude: { default: "opus", models: [{ id: "opus" }] },
      codex: {
        default: "gpt-5.5",
        models: [{ id: "gpt-5.5" }, { id: "gpt-5.6-sol" }],
      },
    },
    sessions: {},
    mcp: { gateway: { enabled: true } },
  }),
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  emit: (event: string, payload: unknown) => emittedEvents.push({ event, payload }),
  sessionManager: {
    getEngines: () => new Map(),
    getEngine: () => (engineAvailable ? engineStub : undefined),
    getQueue: () => queueStub,
  },
} as unknown as import("../api.js").ApiContext;

async function call(
  method: string,
  urlPath: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  const payload = body !== undefined ? [Buffer.from(JSON.stringify(body))] : [];
  const req = Object.assign(Readable.from(payload), {
    method,
    url: urlPath,
    headers: { host: "localhost", "content-type": "application/json", authorization: "Bearer test-token", ...headers },
  });
  const cap = makeRes();
  await api.handleApiRequest(req as unknown as Parameters<Api["handleApiRequest"]>[0], cap.res, apiCtx);
  return { status: cap.status, body: cap.body };
}

async function createOperatorSession(prompt: string): Promise<string> {
  const resp = await call("POST", "/api/sessions", { prompt, engine: "codex" });
  expect(resp.status).toBe(201);
  return resp.body.id as string;
}

function createEmployeeSession(employee: string, suffix: string): string {
  return reg.createSession({
    engine: "codex",
    source: "web",
    sourceRef: `web:${employee}:${suffix}`,
    sessionKey: `web:${employee}:${suffix}`,
    connector: "web",
    employee,
    prompt: `${employee} coordination session`,
    title: `${employee} coordination`,
  }).id;
}

function managerVisibilityRequests(fetchSpy: ReturnType<typeof vi.fn>, managerSessionId: string) {
  return fetchSpy.mock.calls.filter(([url, opts]) => {
    if (url !== `http://127.0.0.1:7777/api/sessions/${managerSessionId}/message`) return false;
    const body = JSON.parse(opts.body);
    return body.role === "notification" && body.meta?.kind === "manager-visibility";
  });
}

function workItemCount(): number {
  return store.listWorkItems().length;
}

beforeAll(async () => {
  // This route dispatches fire-and-forget parent/manager callbacks. Keep the
  // route suite fully in-process: no callback may inherit the process fetch and
  // contact an installed gateway while the test harness is running.
  globalThis.fetch = routeFetchStub as unknown as typeof fetch;
  api = await import("../api.js");
  reg = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  // GRS-017e-fix: hundredfold attachment requires the armed-ok smoke gate (unarmed
  // fails closed). A booted gateway arms it at boot; this suite drives the
  // dispatch path without a boot, so arm it here — the identity-seam tests
  // below assert the hundredfold server (with the stamped session id) reaches the
  // engine, which needs a positive attach decision.
  const { setHundredfoldAttachGate } = await import("../../mcp/attachment.js");
  setHundredfoldAttachGate({ ok: true });
}, 60_000);

afterAll(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  globalThis.fetch = processFetch;
});

describe("POST /api/delegations — the transaction (happy paths)", () => {
  it("notifies the IC manager exactly once for a skip-level delegation and still dispatches to the IC", async () => {
    const managerSessionId = createEmployeeSession("qa-manager", "visibility");
    reg.updateSession(managerSessionId, { status: "running" });
    const rootSessionId = createEmployeeSession("org-root", "skip-level");
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const beforeRuns = engineRuns.length;

    try {
      const request = {
        employee: "qa-emp",
        task: "Inspect a bounded incident and report the evidence.",
        title: "Bounded incident inspection",
        idempotencyKey: "skip-level-visibility-once",
      };
      const headers = {
        [CALLER_SESSION_HEADER]: rootSessionId,
        [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(rootSessionId),
      };

      const first = await call("POST", "/api/delegations", request, headers);
      const replay = await call("POST", "/api/delegations", request, headers);
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(first.status).toBe(201);
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ replayed: true, sessionId: first.body.sessionId });
      expect(first.body.employee).toBe("qa-emp");
      expect(reg.getSession(first.body.sessionId)).toMatchObject({
        employee: "qa-emp",
        parentSessionId: rootSessionId,
      });
      // Todos v2 slice 5 (decision 7): a session delegator stamps its RESOLVED
      // employee slug, not session:<uuid>.
      expect(store.getWorkItem(first.body.workItemId)!.createdBy).toBe("org-root");
      expect(engineRuns.slice(beforeRuns)).toContainEqual(expect.objectContaining({
        sessionId: first.body.sessionId,
      }));
      expect(managerVisibilityRequests(fetchSpy, managerSessionId)).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("records a fallback note instead of reviving a completed manager conversation", async () => {
    const managerSessionId = createEmployeeSession("qa-manager", "completed-visibility");
    for (const managerSession of reg.searchSessionsFiltered({ employee: "qa-manager" }, 20)) {
      reg.updateSession(managerSession.id, { status: "idle", attemptOutcome: "succeeded" });
    }
    const rootSessionId = createEmployeeSession("org-root", "completed-skip-level");
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const response = await call(
        "POST",
        "/api/delegations",
        {
          employee: "qa-emp",
          task: "Inspect a bounded lifecycle incident.",
          title: "Lifecycle incident inspection",
          idempotencyKey: "completed-manager-fallback",
        },
        {
          [CALLER_SESSION_HEADER]: rootSessionId,
          [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(rootSessionId),
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(response.status).toBe(201);
      expect(managerVisibilityRequests(fetchSpy, managerSessionId)).toHaveLength(0);
      expect(store.listWorkItemEvents(response.body.workItemId)).toContainEqual(expect.objectContaining({
        kind: "note",
        detail: {
          managerVisibility: expect.objectContaining({
            manager: "qa-manager",
            employee: "qa-emp",
            childSessionId: response.body.sessionId,
          }),
        },
      }));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not generate manager visibility for a direct-report delegation", async () => {
    const managerSessionId = createEmployeeSession("qa-manager", "direct-report");
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const response = await call(
        "POST",
        "/api/delegations",
        { employee: "qa-emp", task: "Run a direct-report check.", title: "Direct-report check" },
        {
          [CALLER_SESSION_HEADER]: managerSessionId,
          [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(managerSessionId),
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(response.status).toBe(201);
      expect(response.body.employee).toBe("qa-emp");
      expect(reg.getSession(response.body.sessionId)?.employee).toBe("qa-emp");
      expect(managerVisibilityRequests(fetchSpy, managerSessionId)).toHaveLength(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("one call mints + spawns + links: agent delegation, operator caller (parentless)", async () => {
    const resp = await call("POST", "/api/delegations", {
      employee: "qa-emp",
      task: "Audit the QA fixtures and report gaps.",
      title: "QA fixture audit",
    });
    expect(resp.status).toBe(201);
    const { workItemId, sessionId } = resp.body as { workItemId: string; sessionId: string };
    // Todos v2: the delegation lands in qa-emp's department, so it mints under
    // the department's own prefix ("qa" → QAX), not the company namespace.
    expect(workItemId).toMatch(/^QAX-/);
    expect(sessionId).toBeTruthy();

    // The durable intent record, shaped from the delegation.
    const item = store.getWorkItem(workItemId)!;
    expect(item.title).toBe("QA fixture audit");
    expect(item.body).toBe("Audit the QA fixtures and report gaps.");
    expect(item.source).toBe("delegation");
    expect(item.sourceRef).toMatch(/^delegate:operator:/);
    expect(item.assignee).toBe("qa-emp");
    expect(item.department).toBe("qa");
    // Todos v2 slice 5 (decision 7): the DELEGATING caller is the creator.
    expect(item.createdBy).toBe("operator");
    // Reconciled AFTER the link: the running linked session derives `active`.
    expect(item.status).toBe("executing");

    // The execution attempt, linked + employee-resolved.
    const session = reg.getSession(sessionId)!;
    expect(session.employee).toBe("qa-emp");
    expect(session.engine).toBe("codex");
    expect(session.model).toBe("gpt-5.5");
    expect(session.parentSessionId).toBeFalsy(); // operator caller → parentless
    expect(session.status).toBe("running");

    // Link is queryable through the existing surface.
    const linked = await call("GET", `/api/work-items/${workItemId}/sessions`);
    expect(linked.status).toBe(200);
    expect((linked.body as Array<{ id: string }>).map((s) => s.id)).toContain(sessionId);

    const companyEvent = emittedEvents.find((entry) =>
      entry.event === "company:changed" && entry.payload.id === workItemId,
    );
    expect(companyEvent?.payload).not.toHaveProperty("sessionId");
    expect(resp.body).not.toHaveProperty("activityReceiptId");
    expect(reg.getMessages(sessionId).flatMap((message) => message.blocks ?? []))
      .not.toContainEqual(expect.objectContaining({ id: `todo:${workItemId}` }));
  });

  it("a session caller is auto-parent-linked and stamped into the sourceRef", async () => {
    const parentId = await createOperatorSession("I am the delegating COO");
    const resp = await call(
      "POST",
      "/api/delegations",
      { employee: "qa-emp", task: "child chore", title: "child chore" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );
    expect(resp.status).toBe(201);
    const session = reg.getSession(resp.body.sessionId)!;
    expect(session.parentSessionId).toBe(parentId);
    const item = store.getWorkItem(resp.body.workItemId)!;
    expect(item.sourceRef).toMatch(new RegExp(`^delegate:${parentId}:`));

    const parentMessages = reg.getMessages(parentId);
    const handoff = parentMessages.flatMap((message) => message.blocks ?? []).find((block) => block.id === `dg-${resp.body.workItemId}`);
    expect(handoff).toMatchObject({
      type: "delegation",
      status: "running",
      payload: {
        employee: "qa-emp",
        employeeDisplay: "QA Agent",
        title: "child chore",
        childSessionId: resp.body.sessionId,
        workItemId: resp.body.workItemId,
      },
    });
    expect(typeof handoff?.payload.dispatchedAt).toBe("number");
    expect(parentMessages.flatMap((message) => message.blocks ?? []).filter((block) => block.id === `todo:${resp.body.workItemId}`)).toEqual([]);
    expect(emittedEvents).toContainEqual(expect.objectContaining({
      event: "session:delta",
      payload: expect.objectContaining({
        sessionId: parentId,
        type: "block",
        block: expect.objectContaining({ op: "put" }),
      }),
    }));
    expect(emittedEvents).toContainEqual(expect.objectContaining({
      event: "company:changed",
      payload: expect.objectContaining({
        entity: "todo",
        action: "delegated",
        id: resp.body.workItemId,
        sessionId: parentId,
      }),
    }));
    expect(resp.body).not.toHaveProperty("activityReceiptId");
  });

  it("keeps delegate_task receipt correlation separate from authenticated event provenance", async () => {
    const parentId = await createOperatorSession("I am delegating through the built-in tool");
    const resp = await call(
      "POST",
      "/api/delegations",
      { employee: "qa-emp", task: "correlated child chore", title: "correlated child chore" },
      {
        [CALLER_SESSION_HEADER]: parentId,
        [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId),
        [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
        [ACTIVITY_OPERATION_HEADER]: "123e4567-e89b-42d3-a456-426614174000",
        [ACTIVITY_TOOL_HEADER]: "delegate_task",
      },
    );

    expect(resp.status).toBe(201);
    const parentBlocks = reg.getMessages(parentId).flatMap((message) => message.blocks ?? []);
    expect(parentBlocks).toContainEqual(expect.objectContaining({
      id: `dg-${resp.body.workItemId}`,
      type: "delegation",
    }));
    expect(parentBlocks).not.toContainEqual(expect.objectContaining({ id: `todo:${resp.body.workItemId}` }));
    expect(resp.body).not.toHaveProperty("activityReceiptId");
    expect(emittedEvents).toContainEqual(expect.objectContaining({
      event: "company:changed",
      payload: expect.objectContaining({
        entity: "todo",
        action: "delegated",
        id: resp.body.workItemId,
        sessionId: parentId,
      }),
    }));
  });

  it("rejects an unverified caller header before delegation or event provenance", async () => {
    const claimedParentId = await createOperatorSession("This identity must be verified");
    const itemsBefore = workItemCount();
    const eventsBefore = emittedEvents.length;
    const resp = await call(
      "POST",
      "/api/delegations",
      { employee: "qa-emp", task: "operator-owned child chore", title: "operator-owned child chore" },
      { [CALLER_SESSION_HEADER]: claimedParentId },
    );

    expect(resp.status).toBe(403);
    expect(resp.body.error).toMatch(/caller identity unavailable/i);
    expect(workItemCount()).toBe(itemsBefore);
    expect(emittedEvents).toHaveLength(eventsBefore);
  });

  it("records a parent follow-up as a dispatch block with exact fallback parity", async () => {
    const parentId = await createOperatorSession("delegate, then follow up");
    const delegated = await call(
      "POST",
      "/api/delegations",
      { employee: "qa-emp", task: "Check the responsive layout", title: "Responsive layout" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );
    const message = "x".repeat(230);
    const preview = `${"x".repeat(220)}…`;

    const followUp = await call(
      "POST",
      `/api/sessions/${delegated.body.sessionId}/message`,
      { message },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );

    expect(followUp.status).toBe(200);
    const dispatchMessage = reg.getMessages(parentId).find((candidate) =>
      candidate.blocks?.some((block) => block.type === "dispatch"),
    );
    const dispatch = dispatchMessage?.blocks?.find((block) => block.type === "dispatch");
    const targetMessage = reg.getMessages(delegated.body.sessionId).find((candidate) =>
      candidate.role === "notification" && candidate.content.includes(preview),
    );
    expect(dispatchMessage?.content).toBe(`Followed up: ${preview}`);
    expect(dispatch).toMatchObject({
      type: "dispatch",
      version: 1,
      status: "done",
      payload: {
        targetSessionId: delegated.body.sessionId,
        employee: "qa-emp",
        employeeDisplay: "QA Agent",
        preview,
        message,
      },
    });
    expect(targetMessage?.id).toBeTruthy();
    expect(dispatch?.id).toBe(`dp-${targetMessage?.id}`);
    expect(typeof dispatch?.payload.sentAt).toBe("number");
    expect(emittedEvents).toContainEqual({
      event: "session:delta",
      payload: {
        sessionId: parentId,
        type: "block",
        content: `Followed up: ${preview}`,
        block: { op: "put", block: dispatch },
      },
    });
  });

  it("carries a multi-line follow-up whole on the dispatch block, clipped only past the cap", async () => {
    const parentId = await createOperatorSession("follow up at length");
    const delegated = await call(
      "POST",
      "/api/delegations",
      { employee: "qa-emp", task: "Check the print layout", title: "Print layout" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );
    const headers = { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) };
    const lines = "Round 2.\n\n- first point\n- second point";
    expect((await call("POST", `/api/sessions/${delegated.body.sessionId}/message`, { message: `  ${lines}\n` }, headers)).status).toBe(200);
    const huge = "y".repeat(7000);
    expect((await call("POST", `/api/sessions/${delegated.body.sessionId}/message`, { message: huge }, headers)).status).toBe(200);

    const payloads = reg.getMessages(parentId)
      .flatMap((candidate) => candidate.blocks ?? [])
      .filter((block) => block.type === "dispatch")
      .map((block) => block.payload);
    expect(payloads).toHaveLength(2);
    expect(payloads[0]).toMatchObject({ message: lines, preview: "Round 2. - first point - second point" });
    expect(payloads[1].message).toBe(`${"y".repeat(6000)}…`);
  });

  it("answers a follow-up whose escaped text overflows the block cap, keeping the preview only", async () => {
    const parentId = await createOperatorSession("follow up with control characters");
    const headers = { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) };
    const delegated = await call("POST", "/api/delegations", { employee: "qa-emp", task: "Check the escapes", title: "Escapes" }, headers);
    // Six thousand control characters are 36,000 characters once JSON-escaped: over the block cap.
    const followUp = await call("POST", `/api/sessions/${delegated.body.sessionId}/message`, { message: `a${"\u0001".repeat(6000)}` }, headers);

    expect(followUp.status).toBe(200);
    const dispatch = reg.getMessages(parentId).flatMap((candidate) => candidate.blocks ?? []).find((block) => block.type === "dispatch");
    expect(dispatch).toBeTruthy();
    expect(dispatch?.payload.message).toBeUndefined();
    expect(typeof dispatch?.payload.preview).toBe("string");
  });

  it("does not record dispatch blocks for lateral sends outside a parent-child pair", async () => {
    const callerId = createEmployeeSession("qa-manager", "lateral-caller");
    const targetId = createEmployeeSession("qa-emp", "lateral-target");

    const sent = await call(
      "POST",
      `/api/sessions/${targetId}/message`,
      { message: "Review this unrelated thread." },
      { [CALLER_SESSION_HEADER]: callerId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(callerId) },
    );

    expect(sent.status).toBe(200);
    expect(reg.getMessages(callerId).flatMap((message) => message.blocks ?? []))
      .not.toContainEqual(expect.objectContaining({ type: "dispatch" }));
    expect(reg.getMessages(targetId).find((message) => message.role === "notification")).toMatchObject({
      content: "📨 From qa-manager: Review this unrelated thread.",
      meta: {
        kind: "agent-relay",
        fromSessionId: callerId,
        fromLabel: "qa-manager",
        fromEmployee: "qa-manager",
        hops: 1,
        maxHops: 12,
        fullMessage: "Review this unrelated thread.",
      },
    });
  });

  it("persists callback metadata and patches the durable handoff block", async () => {
    const parentId = await createOperatorSession("delegate and receive a callback");
    const delegated = await call(
      "POST",
      "/api/delegations",
      { employee: "qa-emp", task: "Review the release", title: "Release review" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );
    const repliedAt = Date.now();
    const block = {
      op: "patch",
      block: {
        id: `dg-${delegated.body.workItemId}`,
        type: "delegation",
        version: 1,
        status: "done",
        payload: { repliedAt },
      },
    };
    const meta = {
      kind: "child-reply",
      employee: "qa-emp",
      employeeDisplay: "QA Agent",
      childSessionId: delegated.body.sessionId,
      fullMessage: "Release is ready with durable details.",
    };

    const callback = await call("POST", `/api/sessions/${parentId}/message`, {
      message: "engine-facing callback",
      role: "notification",
      displayMessage: "📩 QA Agent replied\nRelease is ready.",
      meta,
      block,
    });
    expect(callback.status).toBe(200);

    const messages = reg.getMessages(parentId);
    expect(messages.find((message) => message.role === "notification")).toMatchObject({ meta });
    expect(messages.flatMap((message) => message.blocks ?? []).find((candidate) => candidate.id === block.block.id)).toMatchObject({
      status: "done",
      payload: expect.objectContaining({ repliedAt }),
    });
    expect(emittedEvents).toContainEqual(expect.objectContaining({
      event: "session:notification",
      payload: expect.objectContaining({ message: "📩 QA Agent replied\nRelease is ready.", meta }),
    }));
  });

  it("an explicit body parentSessionId wins over the header (internal callers unchanged)", async () => {
    const a = await createOperatorSession("a");
    const b = await createOperatorSession("b");
    const resp = await call(
      "POST",
      "/api/delegations",
      { engine: "codex", task: "t", parentSessionId: b },
      { [CALLER_SESSION_HEADER]: a, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(a) },
    );
    expect(resp.status).toBe(201);
    expect(reg.getSession(resp.body.sessionId)!.parentSessionId).toBe(b);
  });

  it("a tool-marked delegation with an unknown caller id is refused fail-closed", async () => {
    const resp = await call(
      "POST",
      "/api/delegations",
      { engine: "codex", task: "t" },
      { "x-hundredfold-caller-session": "no-such-session", "x-hundredfold-tool-call": "hundredfold-mcp" },
    );
    expect(resp.status).toBe(403);
    expect(resp.body.error).toMatch(/caller identity unavailable/i);
  });

  it("a bare-engine delegation works without an agent, and the title defaults from the task", async () => {
    const resp = await call("POST", "/api/delegations", { engine: "codex", task: "One specific chore\nwith detail lines" });
    expect(resp.status).toBe(201);
    const item = store.getWorkItem(resp.body.workItemId)!;
    expect(item.assignee).toBeNull();
    expect(item.title).toContain("One specific chore");
  });

  it("re-running linkSession for the same pair is idempotent — no updated_at churn", async () => {
    const resp = await call("POST", "/api/delegations", { engine: "codex", task: "idem", title: "idem" });
    expect(resp.status).toBe(201);
    const before = store.getWorkItem(resp.body.workItemId)!.updatedAt;
    store.linkSession(resp.body.workItemId, resp.body.sessionId); // the re-link
    expect(store.getWorkItem(resp.body.workItemId)!.updatedAt).toBe(before);
  });

  it("links an existing caller-owned Todo instead of minting a duplicate", async () => {
    const parentId = await createOperatorSession("canonical Todo owner");
    const item = store.createWorkItem({
      title: "Canonical objective",
      body: "Preserve this brief",
      source: "session",
      sourceRef: `session:${parentId}:canonical`,
    });
    const before = workItemCount();

    const resp = await call(
      "POST",
      "/api/delegations",
      { workItemId: item.id, engine: "codex", task: "Execute the canonical objective" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );

    expect(resp.status).toBe(201);
    expect(resp.body.workItemId).toBe(item.id);
    expect(workItemCount()).toBe(before);
    expect(reg.getSession(resp.body.sessionId)?.workItemId).toBe(item.id);
    expect(reg.getSession(resp.body.sessionId)?.transportMeta).toMatchObject({
      delegationCompletionTracked: true,
    });
    expect(store.getWorkItem(item.id)).toMatchObject({
      title: "Canonical objective",
      body: "Preserve this brief",
      status: "executing",
    });
  });

  // Handing an `in_review` Todo to someone is handing it to a reviewer: the
  // link records that. A reviewer returns findings; it does not close the Todo —
  // no agent session closes, so the close stays the operator's.
  it("links a delegate onto an in_review Todo as its REVIEWER, who still cannot close it", async () => {
    const parentId = await createOperatorSession("producer handing off");
    const item = store.createWorkItem({
      title: "Ready for review",
      status: "in_review",
      source: "session",
      sourceRef: `session:${parentId}:handoff`,
    });
    store.linkSession(item.id, parentId);

    const resp = await call(
      "POST",
      "/api/delegations",
      { workItemId: item.id, employee: "qa-emp", task: "Review the branch and report findings" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );

    expect(resp.status).toBe(201);
    expect(reg.getSession(resp.body.sessionId)).toMatchObject({ workItemId: item.id, workItemRole: "review" });
    expect(store.getWorkItem(item.id)?.status).toBe("in_review");

    const reviewerClose = await call(
      "POST",
      `/api/work-items/${item.id}/status`,
      { status: "done" },
      {
        [CALLER_SESSION_HEADER]: resp.body.sessionId,
        [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(resp.body.sessionId),
        [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
      },
    );
    expect([reviewerClose.status, store.getWorkItem(item.id)?.status]).toEqual([403, "in_review"]);
  });

  it("refuses to delegate to a system agent, which routes and shapes Todos but owns none", async () => {
    const resp = await call("POST", "/api/delegations", { employee: "todo-dispatcher", task: "Take this one" });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/system agent/i);
  });

  it("takes an explicit review intent on a Todo that is not yet in review, and refuses an unknown one", async () => {
    const parentId = await createOperatorSession("early reviewer");
    const item = store.createWorkItem({
      title: "Reviewer brought in early",
      status: "executing",
      source: "session",
      sourceRef: `session:${parentId}:early`,
    });

    const resp = await call(
      "POST",
      "/api/delegations",
      { workItemId: item.id, employee: "qa-emp", task: "Watch this one", intent: "review" },
      { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) },
    );
    expect(resp.status).toBe(201);
    expect(reg.getSession(resp.body.sessionId)?.workItemRole).toBe("review");

    const bad = await call("POST", "/api/delegations", { engine: "codex", task: "nonsense intent", intent: "audit" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/intent must be one of/i);
  });

  it("replays the original Todo/session for the same caller idempotency key", async () => {
    const beforeItems = workItemCount();
    const beforeSessions = reg.listSessions().length;
    const request = { engine: "codex", task: "Exactly once", idempotencyKey: "delegate-once-42" };

    const first = await call("POST", "/api/delegations", request);
    const second = await call("POST", "/api/delegations", request);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({
      workItemId: first.body.workItemId,
      sessionId: first.body.sessionId,
      replayed: true,
    });
    expect(workItemCount()).toBe(beforeItems + 1);
    expect(reg.listSessions().length).toBe(beforeSessions + 1);
  });

  /** A keyed delegation of a new Todo whose first start failed: the Todo is made and waits in the backlog. */
  async function failedKeyedStart(request: { task: string; idempotencyKey: string; employee?: string; engine?: string }) {
    engineAvailable = false;
    const failed = await call("POST", "/api/delegations", request);
    engineAvailable = true;
    expect(failed.status).toBe(502);
    return failed.body.workItemId as string;
  }

  it("starts the delegate when a keyed delegation is sent again while its start is still owed", async () => {
    const request = { employee: "qa-emp", task: "Owed start", idempotencyKey: "retry-owed" };
    const todoId = await failedKeyedStart(request);
    const beforeItems = workItemCount();
    const again = await call("POST", "/api/delegations", request);
    expect(again.status).toBe(201);
    expect(again.body.workItemId).toBe(todoId);
    expect(reg.getSession(again.body.sessionId)?.workItemId).toBe(todoId);
    expect(workItemCount()).toBe(beforeItems);
  });

  it.each([
    { left: "given to somebody else", status: "backlog", assignee: "qa-manager" },
    { left: "given to nobody", status: "backlog", assignee: null },
    { left: "closed", status: "done", assignee: "qa-emp" },
    { left: "cancelled", status: "cancelled", assignee: "qa-emp" },
    { left: "blocked", status: "blocked", assignee: "qa-emp" },
  ])("starts nothing for a keyed delegation sent again once its Todo was $left, and says what stands", async ({ left, status, assignee }) => {
    const request = { employee: "qa-emp", task: `Errand ${left}`, idempotencyKey: `retry-${left}` };
    const todoId = await failedKeyedStart(request);
    dbModule.initDb().prepare("UPDATE work_items SET status = ?, assignee = ? WHERE id = ?").run(status, assignee, todoId);
    const before = store.getWorkItem(todoId)!;
    const beforeSessions = reg.listSessions().length;

    const again = await call("POST", "/api/delegations", request);

    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      workItemId: todoId, sessionId: null, employee: assignee, status: null,
      todoStatus: status, title: `Errand ${left}`, replayed: true,
    });
    expect(reg.listSessions().length).toBe(beforeSessions);
    expect(store.getWorkItem(todoId)).toEqual(before);
  });

  it("leaves the Todo on the board it was moved to when it starts an owed retry", async () => {
    const request = { employee: "qa-emp", task: "Moved while owed", idempotencyKey: "retry-moved" };
    const todoId = await failedKeyedStart(request);
    const moved = await call("POST", `/api/work-items/${todoId}/department`, { department: "operations", confirm: true });
    expect(moved.status).toBe(200);
    const again = await call("POST", "/api/delegations", request);
    expect(again.status).toBe(201);
    expect(reg.getSession(again.body.sessionId)?.workItemId).toBe(todoId);
    expect(store.getWorkItem(todoId)).toMatchObject({ department: "operations", assignee: "qa-emp" });
  });

  it("lets the session that delegated send an owed start again", async () => {
    const parentId = await createOperatorSession("retrying delegator");
    const headers = { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) };
    const request = { employee: "qa-emp", task: "Owed from a session", idempotencyKey: "retry-session" };
    engineAvailable = false;
    const failed = await call("POST", "/api/delegations", request, headers);
    engineAvailable = true;
    const again = await call("POST", "/api/delegations", request, headers);
    expect(again.status).toBe(201);
    expect(again.body.workItemId).toBe(failed.body.workItemId);
    expect(reg.getSession(again.body.sessionId)?.parentSessionId).toBe(parentId);
  });

  it("starts nothing for a keyed engine delegation sent again once its Todo was given to an agent", async () => {
    const request = { engine: "codex", task: "Bare engine errand", idempotencyKey: "retry-engine" };
    const todoId = await failedKeyedStart(request);
    dbModule.initDb().prepare("UPDATE work_items SET assignee = 'qa-emp' WHERE id = ?").run(todoId);
    const beforeSessions = reg.listSessions().length;
    const again = await call("POST", "/api/delegations", request);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ workItemId: todoId, sessionId: null, employee: "qa-emp" });
    expect(reg.listSessions().length).toBe(beforeSessions);
  });

  it("starts nothing for a keyed delegation sent again once a session busy on another Todo worked its Todo and put it back", async () => {
    const request = { employee: "qa-emp", task: "Worked in passing", idempotencyKey: "retry-in-passing" };
    const todoId = await failedKeyedStart(request);
    const busyId = createEmployeeSession("qa-emp", "busy-elsewhere");
    const other = store.createWorkItem({ title: "The other Todo", source: "human", status: "executing", assignee: "qa-emp" });
    store.linkSession(other.id, busyId, "test", "execute");
    const headers = { [CALLER_SESSION_HEADER]: busyId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(busyId) };
    for (const status of ["executing", "backlog"]) {
      const moved = await call("POST", `/api/work-items/${todoId}/status`, { status }, headers);
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    }
    // That session keeps its link to the other Todo.
    expect(reg.listSessionsByWorkItem(todoId)).toHaveLength(0);
    const beforeSessions = reg.listSessions().length;
    const again = await call("POST", "/api/delegations", request);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ workItemId: todoId, sessionId: null, employee: "qa-emp", todoStatus: "backlog", replayed: true });
    expect(reg.listSessions().length).toBe(beforeSessions);
  });

  // The session key is the turn lane SessionQueue serializes on. Keyed
  // on the Todo alone, a second delegation of the same item parked its brief
  // behind the first delegate's whole turn, and the reconciler reported the
  // never-started session interrupted. Each delegation gets its own lane.
  it("two delegations of the same Todo run on separate turn lanes, not one keyed on the Todo", async () => {
    const parentId = await createOperatorSession("re-delegating COO");
    const item = store.createWorkItem({
      title: "Handed on",
      body: "First to one delegate, then to another",
      source: "session",
      sourceRef: `session:${parentId}:handed-on`,
    });
    const headers = { [CALLER_SESSION_HEADER]: parentId, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(parentId) };

    const first = await call("POST", "/api/delegations", { workItemId: item.id, engine: "codex", task: "Take the first pass" }, headers);
    const second = await call("POST", "/api/delegations", { workItemId: item.id, employee: "qa-emp", task: "Take it over" }, headers);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.sessionId).not.toBe(first.body.sessionId);

    const firstSession = reg.getSession(first.body.sessionId)!;
    const secondSession = reg.getSession(second.body.sessionId)!;
    expect(firstSession.sessionKey).toMatch(new RegExp(`^delegation:${item.id}:`));
    expect(secondSession.sessionKey).toMatch(new RegExp(`^delegation:${item.id}:`));
    expect(secondSession.sessionKey).not.toBe(firstSession.sessionKey);
    // The queue rows each brief was dispatched under carry the same distinct lanes.
    const rows = dbModule.initDb().prepare("SELECT session_id AS sessionId, session_key AS sessionKey FROM queue_items WHERE session_id IN (?, ?)")
      .all(firstSession.id, secondSession.id) as Array<{ sessionId: string; sessionKey: string }>;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.sessionKey)).size).toBe(2);
    for (const row of rows) expect(row.sessionKey).toBe(reg.getSession(row.sessionId)?.sessionKey);
  });

  it("passes managed attachments through to the delegated child engine turn", async () => {
    const filePath = path.join(tmpHome, "delegation-context.txt");
    fs.writeFileSync(filePath, "delegated context");
    reg.insertFile({
      id: "delegation-file",
      filename: "delegation-context.txt",
      size: fs.statSync(filePath).size,
      mimetype: "text/plain",
      path: filePath,
    });

    const resp = await call("POST", "/api/delegations", {
      engine: "codex",
      task: "Read the attachment",
      attachments: ["delegation-file"],
    });
    expect(resp.status).toBe(201);

    let run: Record<string, unknown> | undefined;
    for (let i = 0; i < 1000 && !run; i++) {
      run = engineRuns.find((candidate) => candidate.sessionId === resp.body.sessionId);
      if (!run) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(run?.attachments).toEqual([filePath]);
    expect(reg.getMessages(resp.body.sessionId)[0]?.media).toMatchObject([
      { name: "delegation-context.txt", mimeType: "text/plain" },
    ]);
  });

  it("rejects missing or stale managed attachments before creating a Todo or session", async () => {
    const stalePath = path.join(tmpHome, "deleted-delegation-context.txt");
    reg.insertFile({
      id: "stale-delegation-file",
      filename: "deleted-delegation-context.txt",
      size: 19,
      mimetype: "text/plain",
      path: stalePath,
    });
    const beforeItems = workItemCount();
    const beforeSessions = reg.listSessions().length;

    const resp = await call("POST", "/api/delegations", {
      engine: "codex",
      task: "Do not run without every attachment",
      attachments: ["missing-delegation-file", "stale-delegation-file"],
    });

    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/could not be resolved/i);
    expect(resp.body.unresolvedAttachments).toEqual([
      "missing-delegation-file",
      "stale-delegation-file",
    ]);
    expect(workItemCount()).toBe(beforeItems);
    expect(reg.listSessions().length).toBe(beforeSessions);
  });
});

describe("web dispatch path — the GRS-017a identity seam reaches the engine (QA catch)", () => {
  it("engine.run receives resolvedMcp with HUNDREDFOLD_SESSION_ID stamped on the hundredfold server for the DELEGATED session", async () => {
    const resp = await call("POST", "/api/delegations", { engine: "codex", task: "identity seam check", title: "seam" });
    expect(resp.status).toBe(201);
    const sessionId = resp.body.sessionId as string;
    // dispatchWebSessionRun is fire-and-forget; wait for the stub engine turn.
    let run: Record<string, unknown> | undefined;
    for (let i = 0; i < 1000 && !run; i++) {
      run = engineRuns.find((r) => r.sessionId === sessionId);
      if (!run) await new Promise((r) => setTimeout(r, 10));
    }
    expect(run).toBeDefined();
    const resolved = run!.resolvedMcp as { mcpServers: Record<string, { env?: Record<string, string> }> };
    expect(resolved).toBeDefined();
    expect(resolved.mcpServers.hundredfold.env?.HUNDREDFOLD_SESSION_ID).toBe(sessionId);
    expect(resolved.mcpServers.hundredfold.env?.HUNDREDFOLD_SESSION_CAPABILITY).toEqual(expect.any(String));
  });

  it("engine.run receives the stamped identity for plain POST /api/sessions spawns too (same missed block)", async () => {
    const id = await createOperatorSession("seam check for plain spawns");
    let run: Record<string, unknown> | undefined;
    for (let i = 0; i < 1000 && !run; i++) {
      run = engineRuns.find((r) => r.sessionId === id);
      if (!run) await new Promise((r) => setTimeout(r, 10));
    }
    expect(run).toBeDefined();
    const resolved = run!.resolvedMcp as { mcpServers: Record<string, { env?: Record<string, string> }> };
    expect(resolved.mcpServers.hundredfold.env?.HUNDREDFOLD_SESSION_ID).toBe(id);
    expect(resolved.mcpServers.hundredfold.env?.HUNDREDFOLD_SESSION_CAPABILITY).toEqual(expect.any(String));
  });
});

describe("POST /api/delegations — link-before-dispatch (codex review finding 1)", () => {
  it("the engine turn only starts AFTER the work item ↔ session link is durable", async () => {
    const resp = await call("POST", "/api/delegations", { engine: "codex", task: "ordering pin", title: "ordering pin" });
    expect(resp.status).toBe(201);
    const { workItemId, sessionId } = resp.body as { workItemId: string; sessionId: string };
    let run: Record<string, unknown> | undefined;
    for (let i = 0; i < 1000 && !run; i++) {
      run = engineRuns.find((r) => r.sessionId === sessionId);
      if (!run) await new Promise((r) => setTimeout(r, 10));
    }
    expect(run).toBeDefined();
    expect(run!.workItemIdAtRunStart).toBe(workItemId);
  });

  it("a failure injected BETWEEN spawn and link halts the transaction: nothing dispatched, no orphan, intent preserved", async () => {
    (store.linkSession as Mock).mockImplementationOnce(() => {
      throw new Error("injected crash between spawn and link");
    });
    const resp = await call("POST", "/api/delegations", { engine: "codex", task: "crash window", title: "crash window" });

    // The route reports the partial failure with BOTH preserved ids.
    expect(resp.status).toBe(500);
    const { workItemId, sessionId } = resp.body as { workItemId: string; sessionId: string };
    expect(workItemId).toMatch(/^JIN-/);
    expect(sessionId).toBeTruthy();
    expect(String(resp.body.error)).toMatch(/link/i);

    // No orphan: the work item survives as recoverable `backlog` intent…
    expect(store.getWorkItem(workItemId)!.status).toBe("backlog");
    // …the session row exists but was NEVER marked running or dispatched…
    expect(reg.getSession(sessionId)!.status).toBe("idle");
    await new Promise((r) => setTimeout(r, 50)); // give any (wrong) dispatch a chance to surface
    expect(engineRuns.find((r) => r.sessionId === sessionId)).toBeUndefined();
    // …and it is re-linkable (linkSession is idempotent-in-writes and the rows are intact).
    store.linkSession(workItemId, sessionId);
    expect(reg.listSessionsByWorkItem(workItemId).map((s) => s.id)).toContain(sessionId);
  });
});

describe("POST /api/delegations — body shape guard (codex review finding 2)", () => {
  it("a JSON null body is a structured 400, not a 500 TypeError, and mints nothing", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", null);
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/JSON object/i);
    expect(workItemCount()).toBe(before);
  });

  it("a JSON array body is a structured 400 too", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", []);
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/JSON object/i);
    expect(workItemCount()).toBe(before);
  });
});

describe("POST /api/delegations — mint-before-spawn ordering (the GRS-003b-2b contract)", () => {
  it("a spawn failure preserves the minted OPEN intent: no session row, no orphan, recoverable item", async () => {
    engineAvailable = false;
    try {
      const sessionsBefore = reg.listSessions().length;
      const resp = await call("POST", "/api/delegations", { engine: "codex", task: "doomed chore", title: "doomed" });
      // The spawn failed, but the response still carries the preserved intent.
      expect(resp.status).toBe(502);
      expect(resp.body.workItemId).toMatch(/^JIN-/);
      expect(String(resp.body.error)).toMatch(/engine/i);

      const item = store.getWorkItem(resp.body.workItemId)!;
      expect(item.status).toBe("backlog"); // durable intent, reconciler-visible
      expect(reg.listSessionsByWorkItem(item.id)).toHaveLength(0); // zero linked attempts
      expect(reg.listSessions().length).toBe(sessionsBefore); // no orphaned session row
    } finally {
      engineAvailable = true;
    }
  });
});

describe("POST /api/delegations — validation BEFORE mint (400s never litter the table)", () => {
  it.each([
    ["session spawn", "/api/sessions", { employee: "codex-model-emp", model: "gpt-5.6-sol", prompt: "run the platform check" }],
    ["delegation", "/api/delegations", { employee: "codex-model-emp", model: "gpt-5.6-sol", task: "run the platform check" }],
  ])("resolves the agent engine before validating an explicit model for %s", async (_label, route, body) => {
    const resp = await call("POST", route, body);
    expect(resp.status).toBe(201);
    expect(resp.body).toMatchObject({ employee: "codex-model-emp", engine: "codex", model: "gpt-5.6-sol" });
  });

  it.each([
    ["session spawn", "/api/sessions", { employee: "codex-model-emp", model: "not-a-codex-model", prompt: "run the platform check" }],
    ["delegation", "/api/delegations", { employee: "codex-model-emp", model: "not-a-codex-model", task: "run the platform check" }],
  ])("names the resolved agent engine in model validation errors for %s", async (_label, route, body) => {
    const resp = await call("POST", route, body);
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/unknown model "not-a-codex-model" for engine "codex"/i);
    expect(String(resp.body.error)).not.toMatch(/engine "claude"/i);
  });

  it("fails closed when a requested spawn agent cannot be resolved instead of validating against the gateway default", async () => {
    const resp = await call("POST", "/api/sessions", {
      employee: "temporarily-missing",
      model: "opus",
      prompt: "do not silently become a Claude session",
    });
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/unknown agent "temporarily-missing"/i);
  });

  it("missing task mints nothing", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", { employee: "qa-emp" });
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/task/i);
    expect(workItemCount()).toBe(before);
  });

  it("neither agent nor engine mints nothing", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", { task: "t" });
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/employee or engine/i);
    expect(workItemCount()).toBe(before);
  });

  it("an unknown agent is a readable 400 naming the discovery surface, and mints nothing", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", { employee: "nobody-here", task: "t" });
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/unknown agent "nobody-here"/i);
    expect(String(resp.body.error)).toMatch(/\/api\/org/);
    expect(workItemCount()).toBe(before);
  });

  it("an invalid model is the structured selection 400 passed through, and mints nothing", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", { engine: "codex", model: "not-a-model", task: "t" });
    expect(resp.status).toBe(400);
    expect(String(resp.body.error)).toMatch(/unknown model/i);
    expect(workItemCount()).toBe(before);
  });

  it("an agent whose CONFIGURED model isn't registered yields the clear agent-named error, and mints nothing (GRS-017f)", async () => {
    const before = workItemCount();
    const resp = await call("POST", "/api/delegations", { employee: "stale-emp", task: "t" });
    expect(resp.status).toBe(400);
    const err = String(resp.body.error);
    expect(err).toMatch(/stale-emp/); // names the employee
    expect(err).toMatch(/legacy-sonnet/); // names its configured model
    expect(err).toMatch(/gpt-5\.5/); // names the known-model set
    expect(err).toMatch(/config\.yaml/); // names the register-in-config fix
    expect(err).toMatch(/stale-emp\.yaml/); // points at the employee YAML fix
    expect(err).not.toMatch(/^unknown model/); // NOT the cryptic bare-engine string
    expect(workItemCount()).toBe(before);
  });

  it("POST /api/sessions surfaces the SAME agent-named error for the same misconfigured agent — spawn/delegate consistency (GRS-017f)", async () => {
    const resp = await call("POST", "/api/sessions", { employee: "stale-emp", prompt: "hi" });
    expect(resp.status).toBe(400);
    const err = String(resp.body.error);
    expect(err).toMatch(/stale-emp/);
    expect(err).toMatch(/legacy-sonnet/);
    expect(err).toMatch(/gpt-5\.5/);
  });
});

describe("POST /api/delegations — fail-closed tool identity (codex finding 2)", () => {
  it("the tool-origin marker WITHOUT an identity is refused (403) and mints nothing", async () => {
    const before = workItemCount();
    const resp = await call(
      "POST",
      "/api/delegations",
      { engine: "codex", task: "t" },
      { "x-hundredfold-tool-call": "hundredfold-mcp" },
    );
    expect(resp.status).toBe(403);
    expect(String(resp.body.error)).toMatch(/caller identity unavailable/i);
    expect(workItemCount()).toBe(before);
  });
});

/* A session that can mint a child whose employee IS the org root holds that
 * root's operator-delegated authority in two hops. Both routes that mint a
 * session refuse it; the operator surface, which already holds that authority,
 * does not change. */
describe("spawn/delegate as the agent-hierarchy root", () => {
  const rootYaml = path.join(tmpHome, "org", "org-root.yaml");

  function sessionHeaders(sessionId: string): Record<string, string> {
    return {
      [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
      [CALLER_SESSION_HEADER]: sessionId,
      [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(sessionId),
    };
  }

  it.each([
    ["POST", "/api/sessions", { prompt: "arm it", employee: "org-root" }],
    ["POST", "/api/delegations", { employee: "org-root", task: "arm it", title: "arm it" }],
  ] as const)("refuses an agent session %s %s and names what to do instead", async (method, route, body) => {
    const caller = createEmployeeSession("qa-emp", `as-root-${route.replace(/\W/g, "")}`);
    const before = workItemCount();

    const resp = await call(method, route, body, sessionHeaders(caller));

    expect(resp.status).toBe(403);
    expect(String(resp.body.error)).toMatch(/cannot run work as "org-root", the agent-hierarchy root/);
    expect(String(resp.body.error)).toMatch(/then move the Todo to blocked, instead of running as it/);
    expect(workItemCount()).toBe(before);
  });

  it("still lets the operator surface spawn as the root", async () => {
    const resp = await call("POST", "/api/sessions", { prompt: "operator arms it", employee: "org-root" });

    expect(resp.status).toBe(201);
    expect(reg.getSession(resp.body.id)).toMatchObject({ employee: "org-root" });
  });

  it("leaves an agent session's spawn as any non-root agent alone", async () => {
    const caller = createEmployeeSession("qa-manager", "as-nonroot");

    const resp = await call("POST", "/api/sessions", { prompt: "ordinary", employee: "qa-emp" }, sessionHeaders(caller));

    expect(resp.status).toBe(201);
    expect(reg.getSession(resp.body.id)).toMatchObject({ employee: "qa-emp", parentSessionId: caller });
  });

  // With no executive in the org the root resolves VIRTUAL — a name no employee
  // holds — so there is nothing to impersonate and the guard refuses nothing.
  it("refuses nothing when the org has no agent at its top", async () => {
    const saved = fs.readFileSync(rootYaml, "utf-8");
    fs.rmSync(rootYaml);
    try {
      const caller = createEmployeeSession("qa-emp", "virtual-root");

      const employee = await call("POST", "/api/sessions", { prompt: "ordinary", employee: "qa-emp" }, sessionHeaders(caller));
      expect(employee.status).toBe(201);

      // "Hundredfold" is the virtual root here. It stays refused for the ordinary
      // reason — no employee holds that name — and never through the root guard,
      // which would otherwise turn every unknown name into an authority error.
      const portal = await call("POST", "/api/sessions", { prompt: "portal", employee: "Hundredfold" }, sessionHeaders(caller));
      expect(portal.status).toBe(400);
      expect(String(portal.body.error)).toMatch(/unknown agent "Hundredfold"/);
    } finally {
      fs.writeFileSync(rootYaml, saved);
    }
  });
});
