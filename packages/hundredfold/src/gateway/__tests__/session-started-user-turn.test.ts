import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, HundredfoldConfig } from "../../shared/types.js";

/**
 * Whether a turn was started by a person's message, as the `session:started` event tells the voice listener:
 * a message from the operator is one, a notification (a child's report, another session's message) is not, so a
 * notification arriving while a reply is being spoken waits for it instead of cutting it off.
 */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-started-user-turn-"));
process.env.HUNDREDFOLD_HOME = home;
const OUTSIDE = process.env.HUNDREDFOLD_VITEST_SYSTEM_TEMP_ROOT ?? "/tmp";
const OWN_CONFIG = fs.mkdtempSync(path.join(OUTSIDE, "started-user-turn-own-"));
process.env.CLAUDE_CONFIG_DIR = OWN_CONFIG;
fs.writeFileSync(path.join(OWN_CONFIG, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", refreshToken: "t", expiresAt: 4_102_444_800_000 } }));

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));
vi.mock("../../shared/claude-profile-signin.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/claude-profile-signin.js")>()),
  verifyLocalClaudeProfile: () => undefined,
}));

let api: typeof import("../api.js");
let registry: typeof import("../../sessions/registry.js");
let db: typeof import("../../shared/db.js");

const config = {
  gateway: { port: 7797, host: "127.0.0.1" },
  engines: { default: "claude", claude: { bin: process.execPath, model: "opus" } },
  models: { claude: { default: "opus", models: [{ id: "opus" }] } },
  connectors: {},
  logging: { file: false, stdout: false, level: "error" },
  sessions: {},
  mcp: {},
  portal: { setupComplete: true },
} as unknown as HundredfoldConfig;

let turnRunning = false;
const kills: string[] = [];
const engine = {
  name: "claude",
  async run(opts: { resumeSessionId?: string }) { return { sessionId: opts.resumeSessionId ?? "thread-1", result: "ok", numTurns: 1 }; },
  isAlive: () => true,
  isTurnRunning: () => turnRunning,
  kill: (id: string) => { kills.push(id); },
  killAll: () => {},
} as unknown as Engine;
const engines = new Map<string, Engine>([["claude", engine]]);

const running: Promise<unknown>[] = [];
const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
/** While a turn is running the serial queue holds the next one back; `parked` is what it holds. */
const parked: Array<() => Promise<unknown>> = [];
const queue = {
  enqueue: async (_key: string, fn: () => Promise<unknown>) => {
    if (turnRunning) { parked.push(fn); return; }
    const turn = fn();
    running.push(turn);
    await turn;
  },
  clearCancelled: () => {}, clearQueue: () => {}, pauseQueue: () => {}, resumeQueue: () => {}, isPaused: () => false,
  holdForCallbackDrain: () => {}, releaseCallbackDrain: () => {}, hasInFlightItem: () => false, getPendingCount: () => 0,
  getRowlessWaitingCount: () => 0, getTransportState: (_key: string, status: string) => status,
};
const context = {
  getConfig: () => config,
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  gatewayBootId: "boot-1",
  emit: (event: string, payload: Record<string, unknown>) => { emitted.push({ event, payload }); },
  sessionManager: { getEngines: () => engines, getEngine: (name: string) => engines.get(name), getQueue: () => queue },
} as unknown as import("../api.js").ApiContext;

async function post(sessionId: string, body: unknown, opts: { expectTurn?: boolean } = {}) {
  let status = 200;
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST", url: `/api/sessions/${sessionId}/message`,
    headers: { host: "gw.test", "content-type": "application/json", authorization: "Bearer test-token" },
  });
  const res = {
    writeHead(next: number) { status = next; return this; }, setHeader() { return this; }, getHeader() { return undefined; },
    end() {}, write() { return true; },
  } as unknown as ServerResponse;
  await api.handleApiRequest(req as unknown as IncomingMessage, res, context);
  if (opts.expectTurn !== false) {
    await vi.waitFor(() => expect(running.length).toBeGreaterThan(0));
    await Promise.all(running);
  }
  return status;
}

const started = () => emitted.filter((e) => e.event === "session:started").map((e) => e.payload);

beforeAll(async () => {
  api = await import("../api.js");
  registry = await import("../../sessions/registry.js");
  db = await import("../../shared/db.js");
  db.initDb();
}, 60_000);

beforeEach(() => {
  running.length = 0;
  parked.length = 0;
  kills.length = 0;
  emitted.length = 0;
  turnRunning = false;
  db.initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM callback_deliveries; DELETE FROM sessions;");
});

let counter = 0;
function idleSession(): string {
  counter += 1;
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `started-${counter}`, model: "opus", employee: "lead" });
  registry.updateSession(session.id, { status: "idle" });
  return session.id;
}

describe("session:started tells whether a person's message started the turn", () => {
  it("a message from the operator, with no turn running, starts a turn at once and is a person's", async () => {
    const id = idleSession();
    expect(await post(id, { message: "Hello there." })).toBeLessThan(300);
    const [message] = registry.getMessages(id);
    // It also names the message the turn reads, so a live view can place it.
    expect(started()).toEqual([{ sessionId: id, userTurn: true, messageIds: [message.id] }]);
  });

  it("a notification from another session, with no turn running, starts a turn at once and is not a person's", async () => {
    const id = idleSession();
    expect(await post(id, { message: "A child reports.", role: "notification" })).toBeLessThan(300);
    expect(started()).toEqual([{ sessionId: id, userTurn: false }]);
  });

  it("a notification arriving mid-turn does not cut the turn off: it waits behind it and starts once it ends", async () => {
    const id = idleSession();
    registry.updateSession(id, { status: "running" });
    turnRunning = true;

    expect(await post(id, { message: "Another session reports.", role: "notification" }, { expectTurn: false })).toBeLessThan(300);

    // The running turn was left alone, and the notification is held, not run.
    expect(kills).toEqual([]);
    expect(emitted.filter((e) => e.event === "session:interrupted")).toEqual([]);
    expect(started()).toEqual([]);
    expect(parked).toHaveLength(1);

    // The turn ends; the queue lets the notification through.
    turnRunning = false;
    const next = parked.shift()!();
    running.push(next);
    await next;
    expect(started()).toEqual([{ sessionId: id, userTurn: false }]);
  });
});
