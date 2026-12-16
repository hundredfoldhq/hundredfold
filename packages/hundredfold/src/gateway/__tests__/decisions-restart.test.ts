import { beforeEach, describe, expect, it, vi } from "vitest";
import { callbacks, createParent, dbModule, makeContext, makeEngine, queueModule, registry, resetCallbackState } from "./helpers/callback-harness.js";
import { withRouteBackedFetch } from "./helpers/callback-requests.js";

/**
 * An answer is claimed in the outbox in the same transaction that records it and is sent after the commit, so a stop
 * between the two loses nothing: the next boot's replay delivers it, once. The send is held back here as a stop would
 * hold it; the replay then runs through the real message route.
 */
vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: vi.fn(async () => "deferred" as const) };
});

beforeEach(() => { resetCallbackState(); });

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
const notificationsOf = (sessionId: string) => registry.getMessages(sessionId).filter((m) => m.role === "notification");

describe("a gateway stop between recording an answer and sending it", () => {
  it("delivers the answer once after the next boot, and the card in the asker's chat resolves with it", async () => {
    const { askDecision, answerDecision } = await import("../../decisions/service.js");
    const asker = createParent("asker");
    const { row } = askDecision(asker.id, { question: "Which way?", options: [{ label: "Fast" }, { label: "Careful" }], recommended: 2 });
    answerDecision(row.id, { kind: "operator", sees: () => true }, { option: 2, surface: "chat" });
    const claimed = dbModule.initDb().prepare("SELECT id, status FROM callback_deliveries WHERE source_attempt = ?").all(`decision:${row.id}`) as Array<{ id: string; status: string }>;
    expect(claimed).toHaveLength(1);
    expect(claimed[0].status).toBe("pending");
    expect(notificationsOf(asker.id)).toEqual([]);

    // The next boot: the outbox's replay finds the claimed row and sends it through the real route.
    callbacks.__resetCallbackRetrySweepForTest();
    const prompts: string[] = [];
    const context = makeContext(makeEngine(prompts), new queueModule.SessionQueue());
    await withRouteBackedFetch(context, {}, async () => {
      await callbacks.recoverPendingSessionDeliveries();
      await settle();
      // And a second replay (a second boot, or the retry sweep) finds nothing left to send.
      await callbacks.recoverPendingSessionDeliveries();
      await settle();
    });

    expect(dbModule.initDb().prepare("SELECT status FROM callback_deliveries WHERE id = ?").pluck().get(claimed[0].id)).toBe("accepted");
    expect(notificationsOf(asker.id)).toHaveLength(1);
    expect(prompts.filter((p) => p.includes(`Decision ${row.id} answered by the operator (chat): 2 · Careful.`))).toHaveLength(1);
    const card = registry.getMessages(asker.id).flatMap((m) => m.blocks ?? []).find((b) => b.id === row.id);
    expect(card).toMatchObject({ status: "done", payload: { state: "answered", answer: { option: 2 } } });
  });
});
