import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  createParent,
  dbModule,
  eventually,
  makeContext,
  queueModule,
  registry,
  resetCallbackState,
  type ApiContext,
} from "./helpers/callback-harness.js";
import { makeResponse } from "./helpers/callback-requests.js";
import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
} from "../../mcp/identity.js";
import { ensureSessionCapability } from "../../mcp/identity.js";
import type { Engine, EngineRunOpts } from "../../shared/types.js";

/**
 * One `send_to_session` that arrives twice (an MCP transport replay of
 * the same pending `tools/call`) must land as ONE turn. These drive the real
 * route, real SQLite and a real SessionQueue; only the engine is a stub, and it
 * blocks so the send stays in flight for the whole replay window — which is the
 * window the incident happened in.
 */

beforeEach(resetCallbackState);

/** An engine whose turn does not finish until the test releases it. */
function blockingEngine(): { engine: Engine; prompts: string[]; release: () => void } {
  const prompts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const engine: Engine = {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      prompts.push(opts.prompt);
      await gate;
      return { sessionId: "stub", result: "acknowledged" };
    },
  };
  return { engine, prompts, release: () => release() };
}

async function post(
  context: ApiContext,
  sessionId: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url: `/api/sessions/${sessionId}/message`,
    headers: {
      host: "gateway.test",
      authorization: "Bearer test-token",
      "content-type": "application/json",
      ...headers,
    },
  });
  const captured = makeResponse();
  await api.handleApiRequest(req as never, captured.res, context);
  return captured;
}

/** The headers the hundredfold MCP toolkit puts on a tool-origin gateway call. */
function toolHeaders(callerSessionId: string): Record<string, string> {
  return {
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    [CALLER_SESSION_HEADER]: callerSessionId,
    [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(callerSessionId),
  };
}

function queueRows(sessionId: string): Array<{ id: string; status: string; internal: number }> {
  return dbModule.initDb()
    .prepare("SELECT id, status, internal FROM queue_items WHERE session_id = ? ORDER BY position ASC")
    .all(sessionId) as Array<{ id: string; status: string; internal: number }>;
}

function notifications(sessionId: string) {
  return registry.getMessages(sessionId).filter((message) => message.role === "notification");
}

describe("a replayed lateral send lands once", () => {
  it("collapses a second POST of the same tool call into the first queue row", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("lateral-replay-target");
    const caller = createParent("lateral-replay-caller");

    const first = await post(context, target.id, { message: "ship it" }, toolHeaders(caller.id));
    const replay = await post(context, target.id, { message: "ship it" }, toolHeaders(caller.id));

    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: "queued" });
    expect(queueRows(target.id)).toHaveLength(1);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({
      status: "duplicate",
      sessionId: target.id,
      queueItemId: queueRows(target.id)[0].id,
    });
    expect(notifications(target.id)).toHaveLength(1);

    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(1);
    });
  });

  it("survives a concurrent burst of identical sends", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("lateral-burst-target");
    const caller = createParent("lateral-burst-caller");

    const responses = await Promise.all(Array.from({ length: 10 }, () => (
      post(context, target.id, { message: "burst" }, toolHeaders(caller.id))
    )));

    expect(responses.map((response) => response.status)).toEqual(Array(10).fill(200));
    expect(responses.filter((response) => response.body.status === "duplicate")).toHaveLength(9);
    expect(queueRows(target.id)).toHaveLength(1);
    expect(notifications(target.id)).toHaveLength(1);

    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(1);
    });
  });

  it("leaves the operator's own sends alone — no identity, no dedupe", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("lateral-operator-target");

    const first = await post(context, target.id, { message: "same words twice" });
    const second = await post(context, target.id, { message: "same words twice" });

    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.body.status, second.body.status]).toEqual(["queued", "queued"]);
    expect(queueRows(target.id)).toHaveLength(2);
    expect(registry.getMessages(target.id).filter((message) => message.role === "user")).toHaveLength(2);

    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
  });
});

describe("a send named with an idempotency key lands once", () => {
  it("collapses a re-worded retry of the same key into the first send", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("keyed-reword-target");
    const caller = createParent("keyed-reword-caller");

    const first = await post(context, target.id, { message: "please review the branch", idempotencyKey: "k-1" }, toolHeaders(caller.id));
    const retry = await post(context, target.id, { message: "Please review the branch.", idempotencyKey: "k-1" }, toolHeaders(caller.id));
    const other = await post(context, target.id, { message: "a different request", idempotencyKey: "k-2" }, toolHeaders(caller.id));

    expect(first.body).toMatchObject({ status: "queued" });
    expect(retry.body).toEqual({ status: "duplicate", sessionId: target.id, queueItemId: first.body.queueItemId });
    expect(other.body).toMatchObject({ status: "queued" });
    expect(queueRows(target.id)).toHaveLength(2);
    expect(notifications(target.id)).toHaveLength(2);

    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(2);
    });
  });

  it("still collapses a retry that arrives after the first send was already read", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("keyed-settled-target");
    const caller = createParent("keyed-settled-caller");

    const first = await post(context, target.id, { message: "run the checks", idempotencyKey: "settled" }, toolHeaders(caller.id));
    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(queueRows(target.id)[0].status).toBe("completed");
    });
    const retry = await post(context, target.id, { message: "run the checks", idempotencyKey: "settled" }, toolHeaders(caller.id));

    expect(retry.body).toMatchObject({ status: "duplicate", queueItemId: first.body.queueItemId });
    expect(queueRows(target.id)).toHaveLength(1);
    expect(notifications(target.id)).toHaveLength(1);
    expect(prompts).toHaveLength(1);
  });

  /** A target parked behind a long turn, so what is sent to it stays `pending`. */
  function parkedTarget(name: string) {
    const { engine, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent(`${name}-target`);
    const caller = createParent(`${name}-caller`);
    let releaseBlocker!: () => void;
    const blocked = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    void queue.enqueue(target.sessionKey, () => blocked);
    return { context, target, caller, finish: () => { releaseBlocker(); release(); } };
  }

  it("sends again under a key whose first send was cancelled unread", async () => {
    const { context, target, caller, finish } = parkedTarget("keyed-cancelled");
    const first = await post(context, target.id, { message: "do X", idempotencyKey: "kc" }, toolHeaders(caller.id));
    dbModule.initDb().prepare("UPDATE queue_items SET status = 'cancelled' WHERE id = ?").run(first.body.queueItemId);

    const again = await post(context, target.id, { message: "do X", idempotencyKey: "kc" }, toolHeaders(caller.id));

    expect(again.body).toMatchObject({ status: "queued" });
    expect(again.body.queueItemId).not.toBe(first.body.queueItemId);
    expect(queueRows(target.id).filter((row) => row.status === "pending")).toHaveLength(1);
    finish();
  });

  it("sends again under the key of a send its sender replaced", async () => {
    const { context, target, caller, finish } = parkedTarget("keyed-withdrawn");
    const a = await post(context, target.id, { message: "version A", idempotencyKey: "ka" }, toolHeaders(caller.id));
    const b = await post(context, target.id, { message: "version B", idempotencyKey: "kb", supersedes: a.body.queueItemId }, toolHeaders(caller.id));
    expect(b.body).toMatchObject({ status: "queued", superseded: "withdrawn" });

    const again = await post(context, target.id, { message: "version A", idempotencyKey: "ka" }, toolHeaders(caller.id));

    expect(again.body).toMatchObject({ status: "queued" });
    expect(again.body.queueItemId).not.toBe(a.body.queueItemId);
    expect(queueRows(target.id).filter((row) => row.status === "pending")).toHaveLength(2);
    finish();
  });

  it("still collapses a retry of a send that was folded into the turn that reads it", async () => {
    const { context, target, caller, finish } = parkedTarget("keyed-folded");
    const a = await post(context, target.id, { message: "first part", idempotencyKey: "kf1" }, toolHeaders(caller.id));
    const b = await post(context, target.id, { message: "second part", idempotencyKey: "kf2" }, toolHeaders(caller.id));
    const { foldParkedLateralSends } = await import("../../sessions/queued-send-supersede.js");
    expect(foldParkedLateralSends(target.sessionKey, b.body.queueItemId)).toEqual([a.body.queueItemId]);

    const retry = await post(context, target.id, { message: "first part", idempotencyKey: "kf1" }, toolHeaders(caller.id));

    expect(retry.body).toMatchObject({ status: "duplicate", queueItemId: a.body.queueItemId });
    expect(queueRows(target.id).filter((row) => row.status === "pending")).toHaveLength(1);
    finish();
  });

  it("scopes a key to its sender and its target", async () => {
    const { engine, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("keyed-scope-target");
    const otherTarget = createParent("keyed-scope-other-target");
    const caller = createParent("keyed-scope-caller");
    const otherCaller = createParent("keyed-scope-other-caller");

    const sends = [
      await post(context, target.id, { message: "m", idempotencyKey: "shared" }, toolHeaders(caller.id)),
      await post(context, target.id, { message: "m", idempotencyKey: "shared" }, toolHeaders(otherCaller.id)),
      await post(context, otherTarget.id, { message: "m", idempotencyKey: "shared" }, toolHeaders(caller.id)),
    ];

    expect(sends.map((send) => send.body.status)).toEqual(["queued", "queued", "queued"]);
    release();
  });

  it("refuses a key that is not a plain non-empty string, queuing nothing", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const target = createParent("keyed-invalid-target");
    const caller = createParent("keyed-invalid-caller");

    for (const idempotencyKey of ["", "   ", 7, "x".repeat(257), "bad\nkey"]) {
      const res = await post(context, target.id, { message: "m", idempotencyKey }, toolHeaders(caller.id));
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/idempotencyKey/);
    }
    expect(queueRows(target.id)).toHaveLength(0);
    expect(notifications(target.id)).toHaveLength(0);
    release();
  });

  it("leaves one message when the response is lost to the client's timeout and the tool call is retried", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("keyed-timeout-target");
    const caller = createParent("keyed-timeout-caller");
    const { buildSessionTools } = await import("../../mcp/session-tools.js");
    const sendTool = buildSessionTools().find((tool) => tool.name === "send_to_session")!;
    // The gateway queues the send, then its answer never reaches the client in time.
    let slowFirst = true;
    const ctx = {
      gatewayUrl: "http://gateway.test",
      callerSessionId: caller.id,
      sessionCapability: ensureSessionCapability(caller.id),
      timeoutMs: 25,
      fetchFn: (async (_url: string, init: RequestInit) => {
        const sent = JSON.parse(String(init.body));
        const reply = await post(context, target.id, sent, toolHeaders(caller.id));
        if (slowFirst) {
          slowFirst = false;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        return { status: reply.status, text: async () => JSON.stringify(reply.body) } as unknown as Response;
      }) as unknown as typeof fetch,
    };

    const args = { sessionId: target.id, message: "please review the branch", idempotencyKey: "retry-me" };
    await expect(sendTool.handler(args, ctx)).rejects.toThrow(/timed out after 25ms.*may already be queued.*same idempotencyKey \("retry-me"\)/s);
    expect(notifications(target.id)).toHaveLength(1);

    // The retry the error asked for, re-worded as an agent would.
    const retried = (await sendTool.handler({ ...args, message: "Please review the branch" }, ctx)) as Record<string, unknown>;

    expect(retried).toMatchObject({ status: "duplicate" });
    expect(queueRows(target.id)).toHaveLength(1);
    expect(notifications(target.id)).toHaveLength(1);
    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(1);
    });
  });
});

describe("the pending-queue resume sweep", () => {
  it("does not re-dispatch an item this process is already holding", async () => {
    const { engine, prompts, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const target = createParent("resume-storm-target");
    const caller = createParent("resume-storm-caller");
    // Occupy the session's serial queue, so the send below stays `pending`:
    // parked behind a running turn is exactly what the sweep cannot see.
    let releaseBlocker!: () => void;
    const blocked = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    void queue.enqueue(target.sessionKey, () => blocked);
    await post(context, target.id, { message: "queued behind a long turn" }, toolHeaders(caller.id));
    const [item] = queueRows(target.id);
    expect(item.status).toBe("pending");

    const dispatches = vi.spyOn(queue, "enqueue");
    for (let reload = 0; reload < 3; reload++) api.resumePendingWebQueueItems(context);

    expect(dispatches.mock.calls.filter((call) => call[2] === item.id)).toHaveLength(0);
    dispatches.mockRestore();

    releaseBlocker();
    release();
    await eventually(() => {
      expect(queue.isRunning(target.sessionKey)).toBe(false);
      expect(prompts).toHaveLength(1);
      expect(queueRows(target.id)[0].status).toBe("completed");
    });
  });
});
