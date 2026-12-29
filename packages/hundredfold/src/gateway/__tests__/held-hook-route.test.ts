import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../sessions/registry.js";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE, ensureSessionCapability } from "../../mcp/identity.js";
import { handleApiRequest, type ApiContext } from "../api.js";
import { HookRegistry } from "../hook-registry.js";
import { wireHeader, hookSessionIdKey } from "../../shared/wire-names.js";

/**
 * The two calls a held session's own processes make to the gateway: the hook its message waits on, and the note from
 * the gateway's server that the engine has its tools. Through the gateway's own request handler.
 */

vi.mock("../../shared/logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));
// The wait for the tools is under a second here, not twenty.
vi.mock("../../sessions/held/handover.js", async (original) => {
  const real = await original<typeof import("../../sessions/held/handover.js")>();
  return { ...real, awaitHandover: (sessionId: string) => real.awaitHandover(sessionId, 600) };
});

const { beginHandover, endHandover, toolsServed } = await import("../../sessions/held/handover.js");

const SECRET = "relay-secret";
const made: string[] = [];
let registry: HookRegistry;

function context(): ApiContext {
  return {
    hookRegistry: registry, hookSecret: SECRET, getConfig: () => ({ gateway: { host: "127.0.0.1" }, engines: { default: "claude" } }),
    connectors: new Map(), startTime: Date.now(),
  } as unknown as ApiContext;
}

async function send(req: IncomingMessage): Promise<{ status: number; body: any }> {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    setHeader() { return this; },
    writeHead(s: number) { status = s; return this; },
    end(buf?: Buffer | string) { if (buf) chunks.push(Buffer.from(buf)); return this; },
  } as unknown as ServerResponse;
  await handleApiRequest(req, res, context());
  const text = Buffer.concat(chunks).toString("utf-8");
  return { status, body: text ? JSON.parse(text) : undefined };
}

function request(url: string, body: unknown, headers: Record<string, string>): IncomingMessage {
  const req = Readable.from([Buffer.from(JSON.stringify(body ?? {}))]) as IncomingMessage;
  req.method = "POST";
  req.url = url;
  req.headers = { host: "127.0.0.1:7799", ...headers };
  (req as any).socket = { remoteAddress: "127.0.0.1" };
  return req;
}

const hook = (sessionId: string, event: Record<string, unknown>, heldProcess?: string) =>
  send(request("/api/internal/hook", { [hookSessionIdKey()]: sessionId, hook: event, ...(heldProcess ? { heldProcess } : {}) }, { [wireHeader("hook-secret")]: SECRET }));

const chat = (held: boolean) => {
  const person = memberIdentity(createUser(initDb(), { email: `hook-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  const created = createSession({ engine: "claude", source: "web", sourceRef: `hook-${Math.random()}`, ...(held ? { held: { person, toolset: "held-chat" as const, tools: ["held_check"] } } : {}) });
  made.push(created.id);
  return created.id;
};

beforeEach(() => { registry = new HookRegistry(); });
afterEach(() => { registry.dispose(); for (const id of made.splice(0)) { endHandover(id); deleteSession(id); } });

describe("a hook of a held session", () => {
  it("is delivered to the turn only when the process that sent it is the session's current one", async () => {
    const id = chat(true);
    const heard: string[] = [];
    registry.register(id, (h) => { heard.push(String(h.hook_event_name)); });
    const token = beginHandover(id);
    expect((await hook(id, { hook_event_name: "StopFailure", error: "authentication_failed" }, "an-earlier-process")).body).toEqual({ ignored: true });
    expect((await hook(id, { hook_event_name: "StopFailure", error: "authentication_failed" })).body).toEqual({ ignored: true });
    expect(heard).toEqual([]);
    expect((await hook(id, { hook_event_name: "SessionStart" }, token)).status).toBe(200);
    expect(heard).toEqual(["SessionStart"]);
  });

  it("is not the current process's once a new one has begun: a refused process still ending cannot end the turn that replaced it", async () => {
    const id = chat(true);
    const heard: string[] = [];
    registry.register(id, (h) => { heard.push(String(h.hook_event_name)); });
    const refused = beginHandover(id);
    const retry = beginHandover(id);
    expect(retry).not.toBe(refused);
    await hook(id, { hook_event_name: "StopFailure", error: "authentication_failed" }, refused);
    expect(heard).toEqual([]);
    await hook(id, { hook_event_name: "SessionStart" }, retry);
    expect(heard).toEqual(["SessionStart"]);
  });

  it("makes the message wait for the gateway's tools, and refuses it when they do not come", async () => {
    const id = chat(true);
    registry.register(id, () => {});
    const token = beginHandover(id);
    const late = await hook(id, { hook_event_name: "UserPromptSubmit", prompt: "hello" }, token);
    expect(late.status).toBe(451);
    expect(late.body.message).toMatch(/tools did not reach the engine/);
  });

  it("lets the message go once the tools were handed over", async () => {
    const id = chat(true);
    const heard: string[] = [];
    registry.register(id, (h) => { heard.push(String(h.hook_event_name)); });
    const token = beginHandover(id);
    expect(toolsServed(id)).toBe(true);
    expect((await hook(id, { hook_event_name: "UserPromptSubmit", prompt: "hello" }, token)).status).toBe(200);
    expect(heard).toEqual(["UserPromptSubmit"]);
  });

  it("waits in the same way for a process confined to a toolset, and no longer once its turn is over", async () => {
    const id = chat(false);
    const heard: string[] = [];
    registry.register(id, (h) => { heard.push(String(h.hook_event_name)); });
    beginHandover(id);
    expect((await hook(id, { hook_event_name: "UserPromptSubmit", prompt: "plan" })).status).toBe(451);
    expect(heard).toEqual([]);
    toolsServed(id);
    expect((await hook(id, { hook_event_name: "UserPromptSubmit", prompt: "plan" })).status).toBe(200);
    endHandover(id);
    expect((await hook(id, { hook_event_name: "UserPromptSubmit", prompt: "and again" })).status).toBe(200);
    expect(heard).toEqual(["UserPromptSubmit", "UserPromptSubmit"]);
  });

  it("is delivered as before for a session that is not held, whatever it says of its process", async () => {
    const id = chat(false);
    const heard: string[] = [];
    registry.register(id, (h) => { heard.push(String(h.hook_event_name)); });
    expect((await hook(id, { hook_event_name: "UserPromptSubmit", prompt: "hello" })).status).toBe(200);
    expect((await hook(id, { hook_event_name: "Stop" }, "whatever")).status).toBe(200);
    expect(heard).toEqual(["UserPromptSubmit", "Stop"]);
  });
});

describe("the note that the engine has its tools", () => {
  const note = (sessionId: string | undefined, capability?: string) => send(request("/api/internal/held/tools-served", {}, {
    ...(sessionId ? { [CALLER_SESSION_HEADER]: sessionId } : {}),
    ...(capability ? { [CALLER_SESSION_CAPABILITY_HEADER]: capability } : {}),
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    authorization: "Bearer test-token",
  }));

  it("is taken from the server of a held session, and says the tools are served", async () => {
    const id = chat(true);
    beginHandover(id);
    const reply = await note(id, ensureSessionCapability(id));
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ served: true });
  });

  it("is taken from the server of a session confined to a toolset while its process is waited for", async () => {
    const id = chat(false);
    beginHandover(id);
    expect((await note(id, ensureSessionCapability(id))).body).toEqual({ served: true });
  });

  it("is refused from a session that is not held, from one that does not prove who it is, and from nobody", async () => {
    const ordinary = chat(false);
    const held = chat(true);
    beginHandover(held);
    expect((await note(ordinary, ensureSessionCapability(ordinary))).status).toBe(403);
    expect((await note(held, "not-its-capability")).status).toBe(403);
    expect((await note(held)).status).toBe(403);
    expect((await note(undefined)).status).toBe(403);
  });
});
