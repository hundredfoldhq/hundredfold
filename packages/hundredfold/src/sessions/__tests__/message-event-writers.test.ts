import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import type { HundredfoldConfig } from "../../shared/types.js";
import {
  EMPLOYEE,
  apiContext,
  connectorMessage,
  connectorStub,
  createTestHome,
  engineResult,
  eventually,
  rateLimitedResult,
  scriptedEngine,
  testConfig,
} from "./helpers/turn-parity-harness.js";

/**
 * The message kinds and problems whole turns write down, through the real runner: each message once, whichever path it
 * took. A child's report reaches its parent over the gateway's own loopback, answered here by the same handler.
 */

createTestHome("hundredfold-event-writers-");
let registry: typeof import("../registry.js");
let api: typeof import("../../gateway/api.js");
let identity: typeof import("../../mcp/identity.js");
let ManagerClass: typeof import("../manager.js").SessionManager;
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
let context: unknown;

beforeAll(async () => {
  registry = await import("../registry.js");
  api = await import("../../gateway/api.js");
  identity = await import("../../mcp/identity.js");
  ({ SessionManager: ManagerClass } = await import("../manager.js"));
  db = (await import("../../shared/db.js")).initDb();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url);
    const answer = await post(pathname, JSON.parse(String(init.body)), init.headers as Record<string, string>);
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
}, 60_000);

afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => { db.exec("DELETE FROM message_events; DELETE FROM messages; DELETE FROM queue_items; DELETE FROM callback_deliveries; DELETE FROM sessions"); });

const employee = { name: EMPLOYEE, engine: "claude", persona: "Event writers fixture" };
const kindsOf = (sessionId: string) => (db.prepare("SELECT kind FROM message_events WHERE session_id = ? ORDER BY id").all(sessionId) as Array<{ kind: string }>).map((row) => row.kind);
const settled = (id: string) => ["idle", "error", "interrupted"].includes(registry.getSession(id)?.status ?? "");

function managerOf(claude: ReturnType<typeof engineResult>[], config: HundredfoldConfig = testConfig()) {
  const engines = new Map<string, unknown>([
    ["claude", scriptedEngine("claude", claude)],
    ["codex", scriptedEngine("codex", [engineResult({ result: "answered by the fallback", sessionId: "native-fb" })])],
  ]);
  const manager = new ManagerClass(config, engines as never, "event-writers-boot");
  context = apiContext(manager, config);
  return manager;
}

async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: { id: string } }> {
  let status = 200;
  let raw = "";
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST", url, headers: { host: "localhost", "content-type": "application/json", ...headers, authorization: "Bearer test-token" },
  });
  const res = {
    writeHead(next: number) { status = next; return this; },
    setHeader() { return this; },
    end(chunk?: Buffer | string) { if (chunk) raw += chunk.toString(); },
  } as unknown as ServerResponse;
  await api.handleApiRequest(req as never, res, context as never);
  return { status, body: JSON.parse(raw || "{}") };
}

async function connectorTurn(manager: ReturnType<typeof managerOf>): Promise<string> {
  const routed = await manager.route(connectorMessage(`stub:events-${Math.random()}`, "hello"), connectorStub(), { employee: employee as never });
  await eventually(() => settled(routed!.sessionId), 20_000);
  return routed!.sessionId;
}

describe("a turn", () => {
  it("writes a connector's message down as system to agent, and its answer as agent to you", async () => {
    const id = await connectorTurn(managerOf([engineResult({ result: "the answer" })]));
    expect(kindsOf(id)).toEqual(["systemToAgent", "agentToOperator"]);
  });

  it("writes a limit down as a stop, and the fallback's answer as a reply", async () => {
    const config = testConfig({ sessions: { rateLimitStrategy: "fallback" } } as Partial<HundredfoldConfig>);
    const { applyLegacyFallbackMigration } = await import("../../shared/engine-fallback.js");
    applyLegacyFallbackMigration(config);
    const id = await connectorTurn(managerOf([rateLimitedResult(3600)], config));
    expect(registry.getMessages(id).map((message) => message.content)).toContain("answered by the fallback");
    expect(kindsOf(id)).toEqual(["systemToAgent", "limitStop", "agentToOperator"]);
  });
});

describe("a session's work for another", () => {
  async function exchange(answer: ReturnType<typeof engineResult>): Promise<{ parent: string; child: string }> {
    managerOf([answer, engineResult({ result: "noted" })]);
    const parent = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:parent", sessionKey: "web:parent" }).id;
    const spawned = await post("/api/sessions", { prompt: "do a part of this", parentSessionId: parent }, {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: parent,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(parent),
    });
    expect(spawned.status).toBe(201);
    // The report has reached the parent, and the parent's turn on it has ended.
    await eventually(() => registry.getMessages(parent).some((message) => message.content === "noted") && settled(parent), 20_000);
    return { parent, child: spawned.body.id };
  }

  it("is the brief and the answer: the report that carries the answer to the parent is not a third message", async () => {
    const { parent, child } = await exchange(engineResult({ result: "the part, done" }));
    expect(registry.getMessages(parent).some((message) => message.role === "notification")).toBe(true);
    expect(kindsOf(child)).toEqual(["agentToAgent", "agentToAgent"]);
    expect(kindsOf(parent)).toEqual(["agentToOperator"]); // the parent's own "noted"
  });

  it("counts a child that failed once too, beside the turn error", async () => {
    const { parent, child } = await exchange(engineResult({ error: "the engine crashed" }));
    expect(kindsOf(child)).toEqual(["agentToAgent", "agentToAgent", "turnError"]);
    expect(kindsOf(parent)).toEqual(["agentToOperator"]);
  });
});
