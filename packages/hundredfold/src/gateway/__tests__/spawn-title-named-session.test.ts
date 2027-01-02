import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { NAMED_SESSION_HEADER } from "../../mcp/identity.js";
import { wireHeader } from "../../shared/wire-names.js";
import { makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * The gateway's token with a session's id beside it is what a session's shell holds, so a chat started that way is an
 * agent's, and one an app's page says it starts is the app's: neither first message goes to the title model, whatever
 * authority the call has.
 */

const startTitleGeneration = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../sessions/title-generation.js", () => ({ startTitleGeneration }));

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-title-named-"));
process.env.HUNDREDFOLD_HOME = tmpHome;
fs.mkdirSync(path.join(tmpHome, "org"), { recursive: true });

type Api = typeof import("../api.js");
type Reg = typeof import("../../sessions/registry.js");
let api: Api;
let reg: Reg;
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

const ctx = {
  getConfig: () => ({
    gateway: {},
    engines: { default: "codex", codex: { bin: "codex", model: "gpt-5.5" } },
    sessions: {},
    mcp: { browser: { enabled: false }, gateway: { enabled: false } },
    portal: { portalName: "COO" },
  }),
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  emit: () => {},
  sessionManager: {
    getEngines: () => new Map(),
    getEngine: () => ({ name: "stub", run: async () => ({ result: "ok" }), isAlive: () => false, kill: () => {}, killAll: () => {} }),
    getQueue: () => ({
      enqueue: async () => {},
      clearCancelled: () => {},
      clearQueue: () => {},
      getPendingCount: () => 0, getRowlessWaitingCount: () => 0,
      getTransportState: (_key: string, status: string) => status,
    }),
  },
} as unknown as import("../api.js").ApiContext;

const OPERATOR = { authorization: "Bearer test-token" };

async function start(headers: Record<string, string>) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ prompt: "a long first message" }))]), {
    method: "POST",
    url: "/api/sessions",
    headers: { host: "localhost", "content-type": "application/json", ...headers },
  });
  let status = 200;
  let raw = "";
  const res = {
    writeHead(code: number) { status = code; return this; },
    setHeader() { return this; },
    end(body?: Buffer | string) { raw += body ?? ""; },
  } as unknown as ServerResponse;
  await api.handleApiRequest(req as unknown as Parameters<Api["handleApiRequest"]>[0], res, ctx);
  expect(status).toBe(201);
  return (JSON.parse(raw) as { id: string }).id;
}

const session = () => reg.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}` });

beforeAll(async () => {
  api = await import("../api.js");
  reg = await import("../../sessions/registry.js");
  db = (await import("../../shared/db.js")).initDb();
}, 60_000);
beforeEach(() => startTitleGeneration.mockClear());

describe("POST /api/sessions and the title model", () => {
  it("is not called for a chat a named session starts", async () => {
    await start({ ...OPERATOR, [NAMED_SESSION_HEADER]: session().id });
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("is not called when the named session carries a private board", async () => {
    makePrivate(db, "private-dept");
    const caller = session();
    markSession(db, caller.id, "private-dept");
    const id = await start({ ...OPERATOR, [NAMED_SESSION_HEADER]: caller.id });
    expect(db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(id)).toEqual(["private-dept"]);
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("is not called for a chat an app's page starts with the operator's sign-in", async () => {
    await start({ ...OPERATOR, [wireHeader("caller-kind")]: "page" });
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("is still called for the operator's own start", async () => {
    await start(OPERATOR);
    expect(startTitleGeneration).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/sessions and the chat list's record of an automated start", () => {
  const marked = (id: string) => reg.getSession(id)?.transportMeta?.automatedStart === true;

  it("marks a start by a named session or an app's page, which otherwise reads like a New chat", async () => {
    expect(marked(await start({ ...OPERATOR, [NAMED_SESSION_HEADER]: session().id }))).toBe(true);
    expect(marked(await start({ ...OPERATOR, [wireHeader("caller-kind")]: "page" }))).toBe(true);
  });

  it("leaves the operator's own start unmarked", async () => {
    const id = await start(OPERATOR);
    expect(marked(id)).toBe(false);
    expect(reg.getSession(id)?.sourceRef).toMatch(/^web:\d+$/);
  });
});
