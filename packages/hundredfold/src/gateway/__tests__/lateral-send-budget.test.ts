import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  createParent,
  dbModule,
  makeContext,
  queueModule,
  resetCallbackState,
  type ApiContext,
} from "./helpers/callback-harness.js";
import { makeResponse } from "./helpers/callback-requests.js";
import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  ensureSessionCapability,
} from "../../mcp/identity.js";
import type { Engine, EngineRunOpts } from "../../shared/types.js";
import { sessionCommGuards } from "../session-comm-guards.js";

/**
 * A send that turns out to be a duplicate queues nothing, so it must cost no
 * budget: only a send that is actually queued is charged to the pair budget or
 * the relay hop budget. These drive the real route and the real guards; only the
 * engine is a stub.
 */

beforeEach(resetCallbackState);
afterEach(() => { vi.restoreAllMocks(); });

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


describe("a duplicate send costs no budget", () => {
  it("keeps a keyed reply at one pair message however often it is retried", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const x = createParent("budget-keyed-x");
    const y = createParent("budget-keyed-y");
    // y asked x something, so x answering is a reply, charged to the pair budget.
    expect((await post(context, x.id, { message: "question" }, toolHeaders(y.id))).body.status).toBe("queued");

    const first = await post(context, y.id, { message: "answer", idempotencyKey: "reply-1" }, toolHeaders(x.id));
    expect(first.body).toMatchObject({ status: "queued" });
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(1);

    // More retries than the pair budget allows in total.
    const retries = sessionCommGuards.pairMaxMessages() + 5;
    for (let i = 0; i < retries; i++) {
      const retry = await post(context, y.id, { message: "answer", idempotencyKey: "reply-1" }, toolHeaders(x.id));
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ status: "duplicate", queueItemId: first.body.queueItemId });
    }

    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(1);
    expect(queueRows(y.id)).toHaveLength(1);
    // Later, distinct sends are still allowed.
    const next = await post(context, y.id, { message: "a second, different answer", idempotencyKey: "reply-2" }, toolHeaders(x.id));
    expect(next.body).toMatchObject({ status: "queued" });
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(2);
    release();
  });

  it("keeps an identical-text reply at one pair message", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const x = createParent("budget-text-x");
    const y = createParent("budget-text-y");
    await post(context, x.id, { message: "question" }, toolHeaders(y.id));

    await post(context, y.id, { message: "same words" }, toolHeaders(x.id));
    for (let i = 0; i < sessionCommGuards.pairMaxMessages() + 5; i++) {
      const retry = await post(context, y.id, { message: "same words" }, toolHeaders(x.id));
      expect(retry.body.status).toBe("duplicate");
    }

    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(1);
    const next = await post(context, y.id, { message: "different words" }, toolHeaders(x.id));
    expect(next.body).toMatchObject({ status: "queued" });
    release();
  });

  it("answers a retry of a landed send as a duplicate even when the pair budget is spent", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const x = createParent("budget-spent-x");
    const y = createParent("budget-spent-y");
    await post(context, x.id, { message: "question" }, toolHeaders(y.id));
    const cap = sessionCommGuards.pairMaxMessages();
    const sent: Array<{ body: Record<string, unknown> }> = [];
    for (let i = 0; i < cap; i++) {
      sent.push(await post(context, y.id, { message: `reply ${i}`, idempotencyKey: `spent-${i}` }, toolHeaders(x.id)));
    }
    expect(sent.every((reply) => reply.body.status === "queued")).toBe(true);
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(cap);

    // The budget is exactly spent: a new send is refused, a retry of one that landed is not.
    const fresh = await post(context, y.id, { message: "one too many", idempotencyKey: "spent-new" }, toolHeaders(x.id));
    expect(fresh.status).toBe(400);
    expect(fresh.body.error).toMatch(/pair budget/);
    const retry = await post(context, y.id, { message: "reply 0", idempotencyKey: "spent-0" }, toolHeaders(x.id));
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ status: "duplicate", queueItemId: sent[0].body.queueItemId });
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(cap);
    release();
  });

  it("answers a retry of a landed relay as a duplicate even when the relay budget is spent", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const a = createParent("budget-relay-spent-a");
    const b = createParent("budget-relay-spent-b");
    const first = await post(context, b.id, { message: "forward this", idempotencyKey: "relay-spent" }, toolHeaders(a.id));
    expect(first.body).toMatchObject({ status: "queued" });
    // a is now at the end of a relay chain: a new relay from it is refused.
    sessionCommGuards.recordDelivery(a.id, sessionCommGuards.maxHops());
    const fresh = await post(context, b.id, { message: "forward something else" }, toolHeaders(a.id));
    expect(fresh.status).toBe(400);
    expect(fresh.body.error).toMatch(/relay budget/);

    const retry = await post(context, b.id, { message: "forward this", idempotencyKey: "relay-spent" }, toolHeaders(a.id));
    const sameWords = await post(context, b.id, { message: "forward this" }, toolHeaders(a.id));

    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ status: "duplicate", queueItemId: first.body.queueItemId });
    // The same words without a key are a different identity: not a duplicate, so budget applies.
    expect(sameWords.status).toBe(400);
    expect(queueRows(b.id)).toHaveLength(1);
    release();
  });

  it("answers a retry of a send still queued past the key window as a duplicate at a spent budget", async () => {
    const { engine, release } = blockingEngine();
    const queue = new queueModule.SessionQueue();
    const context = makeContext(engine, queue);
    const x = createParent("budget-aged-x");
    const y = createParent("budget-aged-y");
    // y is parked behind a long turn, so what x sends stays pending.
    let releaseBlocker!: () => void;
    const blocked = new Promise<void>((resolve) => { releaseBlocker = resolve; });
    void queue.enqueue(y.sessionKey, () => blocked);
    await post(context, x.id, { message: "question" }, toolHeaders(y.id));
    const cap = sessionCommGuards.pairMaxMessages();
    const sent = [];
    for (let i = 0; i < cap; i++) sent.push(await post(context, y.id, { message: `reply ${i}`, idempotencyKey: `aged-${i}` }, toolHeaders(x.id)));
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(cap);
    // The first send has now been waiting longer than the window a key binds after settling.
    dbModule.initDb().prepare("UPDATE queue_items SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 11 * 60_000).toISOString(), sent[0].body.queueItemId);

    const retry = await post(context, y.id, { message: "reply 0", idempotencyKey: "aged-0" }, toolHeaders(x.id));

    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ status: "duplicate", queueItemId: sent[0].body.queueItemId });
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(cap);
    releaseBlocker();
    release();
  });

  it("does not tag the receiver or mark the sender again for a duplicate relay", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const a = createParent("budget-relay-a");
    const b = createParent("budget-relay-b");
    const first = await post(context, b.id, { message: "fyi", idempotencyKey: "relay-1" }, toolHeaders(a.id));
    expect(first.body).toMatchObject({ status: "queued" });
    expect(sessionCommGuards.hasMessaged(a.id, b.id)).toBe(true);
    const record = vi.spyOn(sessionCommGuards, "recordDelivery");
    const pair = vi.spyOn(sessionCommGuards, "recordPairDelivery");

    const retry = await post(context, b.id, { message: "fyi", idempotencyKey: "relay-1" }, toolHeaders(a.id));

    expect(retry.body).toMatchObject({ status: "duplicate" });
    expect(record).not.toHaveBeenCalled();
    expect(pair).not.toHaveBeenCalled();
    release();
  });

  it("charges a send that is queued, and one that was never accepted is not charged", async () => {
    const { engine, release } = blockingEngine();
    const context = makeContext(engine, new queueModule.SessionQueue());
    const x = createParent("budget-charge-x");
    const y = createParent("budget-charge-y");
    await post(context, x.id, { message: "question" }, toolHeaders(y.id));

    // Refused before it is queued (a bad key): costs nothing.
    const bad = await post(context, y.id, { message: "answer", idempotencyKey: "" }, toolHeaders(x.id));
    expect(bad.status).toBe(400);
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(0);

    const ok = await post(context, y.id, { message: "answer" }, toolHeaders(x.id));
    expect(ok.body).toMatchObject({ status: "queued" });
    expect(sessionCommGuards.pairCount(x.id, y.id)).toBe(1);
    release();
  });
});
