import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, HundredfoldConfig } from "../../shared/types.js";

/**
 * Messages queued while a turn runs are stored in the order the engine reads them: each after
 * everything the turn it waited behind wrote, its final answer included, and before its own answer.
 * Driven through POST /api/sessions/:id/message and the real settle path, with a serial lane and an
 * engine whose turns end only when the test says so.
 */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-queued-order-"));
process.env.HUNDREDFOLD_HOME = home;
const OUTSIDE = process.env.HUNDREDFOLD_VITEST_SYSTEM_TEMP_ROOT ?? "/tmp";
const OWN_CONFIG = fs.mkdtempSync(path.join(OUTSIDE, "queued-order-own-"));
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
let SessionQueue: typeof import("../../sessions/queue.js").SessionQueue;

const config = {
  gateway: { port: 7798, host: "127.0.0.1" },
  engines: { default: "claude", claude: { bin: process.execPath, model: "opus" } },
  models: { claude: { default: "opus", models: [{ id: "opus" }] } },
  connectors: {},
  logging: { file: false, stdout: false, level: "error" },
  sessions: {},
  mcp: {},
  portal: { setupComplete: true },
} as unknown as HundredfoldConfig;

/** One gate per turn, in the order turns start; a turn answers with the prompt it read once its gate opens. */
const gates: Array<{ prompt: string; open: () => void }> = [];
let turnRunning = false;
const engine = {
  name: "claude",
  async run(opts: { prompt: string; resumeSessionId?: string }) {
    turnRunning = true;
    await new Promise<void>((resolve) => gates.push({ prompt: opts.prompt, open: resolve }));
    turnRunning = false;
    return { sessionId: opts.resumeSessionId ?? "thread-1", result: `answer to ${opts.prompt.trim()}`, numTurns: 1 };
  },
  isAlive: () => true,
  isTurnRunning: () => turnRunning,
  kill: () => {},
  killAll: () => {},
} as unknown as Engine;
const engines = new Map<string, Engine>([["claude", engine]]);

/** The real session queue: one lane per session, rows claimed by position, cancelled rows skipped. */
let queue: import("../../sessions/queue.js").SessionQueue;
const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
const context = {
  getConfig: () => config,
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  gatewayBootId: "boot-1",
  emit: (event: string, payload: Record<string, unknown>) => { emitted.push({ event, payload }); },
  sessionManager: { getEngines: () => engines, getEngine: (name: string) => engines.get(name), getQueue: () => queue },
} as unknown as import("../api.js").ApiContext;

async function post(sessionId: string, body: Record<string, unknown>): Promise<{ status: number; messageId?: string }> {
  let status = 200;
  let raw = "";
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST", url: `/api/sessions/${sessionId}/message`,
    headers: { host: "gw.test", "content-type": "application/json", authorization: "Bearer test-token" },
  });
  const res = {
    writeHead(next: number) { status = next; return this; }, setHeader() { return this; }, getHeader() { return undefined; },
    end(chunk?: string | Buffer) { if (chunk) raw += chunk.toString(); }, write() { return true; },
  } as unknown as ServerResponse;
  await api.handleApiRequest(req as unknown as IncomingMessage, res, context);
  return { status, messageId: raw ? (JSON.parse(raw) as { messageId?: string }).messageId : undefined };
}

/** Open the gate of the turn that is running now and wait for the next one to start, or for the lane to settle. */
async function finishTurn(expectNext: boolean): Promise<void> {
  const index = gates.length - 1;
  gates[index].open();
  if (expectNext) await vi.waitFor(() => expect(gates.length).toBe(index + 2));
  else await vi.waitFor(() => expect(registry.getSession(currentSession)?.status).not.toBe("running"));
}

const transcript = (id: string) => registry.getMessages(id).map((m) => `${m.role}: ${m.content}`);
const startedIds = () => emitted.filter((e) => e.event === "session:started").map((e) => e.payload.messageIds);

beforeAll(async () => {
  api = await import("../api.js");
  registry = await import("../../sessions/registry.js");
  db = await import("../../shared/db.js");
  ({ SessionQueue } = await import("../../sessions/queue.js"));
  db.initDb();
}, 60_000);

beforeEach(() => {
  gates.length = 0;
  emitted.length = 0;
  turnRunning = false;
  queue = new SessionQueue();
  db.initDb().exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
});

let counter = 0;
let currentSession = "";
function idleSession(): string {
  counter += 1;
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `queued-order-${counter}`, model: "opus", employee: "lead" });
  registry.updateSession(session.id, { status: "idle" });
  currentSession = session.id;
  return session.id;
}

describe("messages queued during a running turn are stored in delivery order", () => {
  it("each queued message lands after the answer it waited behind, and the transcript reads in delivery order", async () => {
    const id = idleSession();
    const first = await post(id, { message: "one" });
    expect(first.status).toBeLessThan(300);
    await vi.waitFor(() => expect(gates).toHaveLength(1));

    // Two messages queued while turn one runs, then turn one writes more (a tool call) before it ends.
    const second = await post(id, { message: "two", delivery: "queue" });
    const third = await post(id, { message: "three", delivery: "queue" });
    registry.insertMessage(id, "assistant", "turn one, still working");

    await finishTurn(true);
    expect(gates.map((g) => g.prompt.trim())).toEqual(["one", "two"]);
    await finishTurn(true);
    expect(gates.map((g) => g.prompt.trim())).toEqual(["one", "two", "three"]);
    await finishTurn(false);

    // Delivery order (the prompts above) and transcript order agree.
    expect(transcript(id)).toEqual([
      "user: one",
      "assistant: turn one, still working",
      "assistant: answer to one",
      "user: two",
      "assistant: answer to two",
      "user: three",
      "assistant: answer to three",
    ]);
    // The live view is told which message each turn reads.
    expect(startedIds()).toEqual([[first.messageId], [second.messageId], [third.messageId]]);
    // The moved rows keep when they were first accepted.
    const moved = registry.getMessages(id).find((m) => m.id === third.messageId)!;
    expect(typeof moved.meta?.queuedAt).toBe("number");
    expect(moved.meta!.queuedAt as number).toBeLessThan(moved.timestamp);
  });

  it("send-now folds the parked messages into one turn and stores them together, in send order, after the cut turn", async () => {
    const id = idleSession();
    await post(id, { message: "one" });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const parked = await post(id, { message: "two", delivery: "queue" });
    // The turn being cut writes after "two" was parked, before "three" cuts it off.
    registry.insertMessage(id, "assistant", "turn one, still working");
    const now = await post(id, { message: "three", delivery: "now" });

    // The interrupt kills nothing here (the fake ignores kill); turn one ends and the merged turn runs.
    await finishTurn(true);
    expect(gates).toHaveLength(2);
    expect(gates[1].prompt).toContain("two\n\nthree");
    await finishTurn(false);

    // Both messages come after everything the cut turn wrote, together and in send order, then their one answer.
    const rows = transcript(id);
    expect(rows[0]).toBe("user: one");
    expect(rows.indexOf("assistant: turn one, still working")).toBeLessThan(rows.indexOf("user: two"));
    expect(rows.slice(-3, -1)).toEqual(["user: two", "user: three"]);
    expect(rows.at(-1)).toMatch(/^assistant: answer to /);
    expect(startedIds()[1]).toEqual([parked.messageId, now.messageId]);
    const stored = registry.getMessages(id);
    for (const messageId of [parked.messageId, now.messageId]) {
      expect(typeof stored.find((m) => m.id === messageId)!.meta?.queuedAt).toBe("number");
    }
  });

  it("a message sent with no turn running stays where it is", async () => {
    const id = idleSession();
    const only = await post(id, { message: "one" });
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const before = registry.getMessages(id).find((m) => m.id === only.messageId)!;
    await finishTurn(false);
    const after = registry.getMessages(id).find((m) => m.id === only.messageId)!;
    expect(after.timestamp).toBe(before.timestamp);
    expect(after.meta?.queuedAt).toBeUndefined();
  });
});
