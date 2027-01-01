import { beforeEach, describe, expect, it } from "vitest";
import { CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE, ensureSessionCapability } from "../../mcp/identity.js";
import { createParent, eventually, registry, resetCallbackState } from "./helpers/callback-harness.js";
import { parkedRows, request, runningInterruptibleSession, send, transcriptTexts } from "./helpers/queue-delivery-harness.js";

/**
 * The per-message delivery choice against the real route handler, a real
 * SessionQueue and real SQLite: `delivery: "queue"` waits for the running
 * turn, `delivery: "now"` cuts it off, and the queue's send-now verb
 * force-sends everything parked. Queued messages drain one per turn, in
 * the order they were sent, unless a send-now takes them with it as one turn.
 */

beforeEach(resetCallbackState);

describe("POST /message delivery choice", () => {
  it("queues two messages behind a running turn without interrupting, then delivers them in order, one per turn", async () => {
    const { context, session, prompts, kills, releaseNext } = await runningInterruptibleSession("delivery-queue");
    await send(context, session.id, "queued one", { delivery: "queue" });
    await send(context, session.id, "queued two", { delivery: "queue" });

    expect(kills).toEqual([]);
    expect(prompts).toEqual(["running turn"]);
    expect((await parkedRows(context, session.id)).map((row) => row.prompt)).toEqual(["queued one", "queued two"]);

    releaseNext();
    await eventually(() => expect(prompts).toEqual(["running turn", "queued one"]));
    releaseNext();
    await eventually(() => expect(prompts).toEqual(["running turn", "queued one", "queued two"]));
    releaseNext();
  });

  it("send-now delivery interrupts the running turn as before", async () => {
    const { context, session, prompts, kills, releaseNext } = await runningInterruptibleSession("delivery-now");
    await send(context, session.id, "do this instead", { delivery: "now" });

    expect(kills).toHaveLength(1);
    // The interrupted turn's prompt is carried forward into the next turn's.
    await eventually(() => expect(prompts[1]).toContain("do this instead"));
    releaseNext();
  });

  it("send-now with messages already queued sends them and itself as one turn, in send order", async () => {
    const { context, queue, session, prompts, kills, releaseNext } = await runningInterruptibleSession("delivery-now-squash");
    await send(context, session.id, "parked one", { delivery: "queue" });
    await send(context, session.id, "parked two", { delivery: "queue" });

    const urgent = await send(context, session.id, "urgent correction", { delivery: "now" });

    expect(kills).toHaveLength(1);
    // Nothing is left for the operator to act on: the cards clear at once.
    expect(await parkedRows(context, session.id)).toEqual([]);
    const mergedId = (urgent.body as { queueItemId: string }).queueItemId;
    expect(registry.getQueueItem(mergedId)!.prompt).toBe("parked one\n\nparked two\n\nurgent correction");
    // The merged message was sent: it cannot be withdrawn from under its turn.
    expect((await request(context, "DELETE", `/api/sessions/${session.id}/queue/${mergedId}`)).status).toBe(404);
    await eventually(() => expect(prompts[1]).toContain("parked one\n\nparked two\n\nurgent correction"));
    // Every message was sent, so every bubble stays.
    expect(await transcriptTexts(context, session.id)).toEqual(expect.arrayContaining(["parked one", "parked two", "urgent correction"]));
    releaseNext();
    await eventually(() => expect(queue.getPendingCount(session.sessionKey)).toBe(0));
    expect(prompts).toHaveLength(2);
  });

  it("refuses an unknown delivery value instead of falling back to interrupting", async () => {
    const { context, session, prompts, kills, releaseNext } = await runningInterruptibleSession("delivery-unknown");

    const refused = await send(context, session.id, "typo", { delivery: "later" });

    expect(refused.status).toBe(400);
    expect(kills).toEqual([]);
    expect(await parkedRows(context, session.id)).toEqual([]);
    expect(await transcriptTexts(context, session.id)).not.toContain("typo");
    expect(prompts).toEqual(["running turn"]);
    releaseNext();
  });

  it("does not deliver a cancelled queued message", async () => {
    const { context, session, prompts, releaseNext } = await runningInterruptibleSession("delivery-cancel");
    await send(context, session.id, "keep me", { delivery: "queue" });
    await send(context, session.id, "drop me", { delivery: "queue" });
    const dropped = (await parkedRows(context, session.id)).find((row) => row.prompt === "drop me")!;

    const cancelled = await request(context, "DELETE", `/api/sessions/${session.id}/queue/${dropped.id}`);
    expect(cancelled.status).toBe(200);
    // Its bubble goes with it: a message that never ran must not read as sent.
    expect(await transcriptTexts(context, session.id)).toContain("keep me");
    expect(await transcriptTexts(context, session.id)).not.toContain("drop me");

    releaseNext();
    await eventually(() => expect(prompts).toEqual(["running turn", "keep me"]));
    releaseNext();
    // Give a wrongly-delivered cancelled message a chance to appear, then check it did not.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(prompts).toEqual(["running turn", "keep me"]);
  });

  it("cancel withdraws the message the row was created for, after a send-now moved another ahead", async () => {
    const { context, session, releaseNext } = await runningInterruptibleSession("delivery-cancel-moved");
    const first = await send(context, session.id, "first parked", { delivery: "queue" });
    await send(context, session.id, "second parked", { delivery: "queue" });
    const [headRow, secondRow] = await parkedRows(context, session.id);
    await request(context, "POST", `/api/sessions/${session.id}/queue/${secondRow.id}/send-now`, {});

    const cancelled = await request(context, "DELETE", `/api/sessions/${session.id}/queue/${headRow.id}`);

    expect(cancelled.status).toBe(200);
    expect((cancelled.body as { messageId?: string }).messageId).toBe((first.body as { messageId: string }).messageId);
    expect(await transcriptTexts(context, session.id)).not.toContain("first parked");
    expect(await transcriptTexts(context, session.id)).toContain("second parked");
    releaseNext();
    releaseNext();
  });

  it("refuses to cancel a queued message through another session", async () => {
    const { context, session, releaseNext } = await runningInterruptibleSession("delivery-cancel-owner");
    await send(context, session.id, "not yours", { delivery: "queue" });
    const parked = (await parkedRows(context, session.id))[0]!;
    const other = createParent("delivery-cancel-other");

    const refused = await request(context, "DELETE", `/api/sessions/${other.id}/queue/${parked.id}`);

    expect(refused.status).toBe(404);
    expect((await parkedRows(context, session.id)).map((row) => row.prompt)).toEqual(["not yours"]);
    expect(await transcriptTexts(context, session.id)).toContain("not yours");
    releaseNext();
    releaseNext();
  });
});

describe("whose words a turn's message is", () => {
  it("is the operator's for a message they sent, parked or not, and nobody's for a notification", async () => {
    const { context, session, typed, releaseNext } = await runningInterruptibleSession("typed-sent");
    await send(context, session.id, "typed while it ran", { delivery: "queue" });
    await send(context, session.id, "a report came in", { role: "notification" });
    releaseNext();
    await eventually(() => expect(typed).toEqual(["running turn", "typed while it ran"]));
    releaseNext();
    await eventually(() => expect(typed).toEqual(["running turn", "typed while it ran", undefined]));
    releaseNext();
  });

  it("is the row's text as it stands when it runs, after an edit", async () => {
    const { context, session, typed, releaseNext } = await runningInterruptibleSession("typed-edited");
    await send(context, session.id, "first wording", { delivery: "queue" });
    const row = (await parkedRows(context, session.id))[0]!;
    await request(context, "PATCH", `/api/sessions/${session.id}/queue/${row.id}`, { prompt: "second wording" });
    releaseNext();
    await eventually(() => expect(typed[1]).toBe("second wording"));
    releaseNext();
  });

  it("is the operator's for messages sent together, unless one of them was not theirs", async () => {
    const { context, session, typed, releaseNext } = await runningInterruptibleSession("typed-merged");
    await send(context, session.id, "one", { delivery: "queue" });
    await send(context, session.id, "two", { delivery: "now" });
    await eventually(() => expect(typed[1]).toBe("one\n\ntwo"));
    registry.enqueueQueueItem(session.id, session.sessionKey, "not theirs", { dispatch: { attachments: [], speechDerived: false } });
    await send(context, session.id, "three", { delivery: "now" });
    await eventually(() => expect(typed).toHaveLength(3));
    expect(typed[2]).toBeUndefined();
    releaseNext();
  });
});

describe("DELETE /api/sessions/:id/queue (clear all)", () => {
  it("withdraws every parked message's bubble, names them in the event, and delivers none", async () => {
    const { context, session, prompts, events, releaseNext } = await runningInterruptibleSession("clear-all");
    const first = await send(context, session.id, "clear me one", { delivery: "queue" });
    const second = await send(context, session.id, "clear me two", { delivery: "queue" });
    events.length = 0;

    const cleared = await request(context, "DELETE", `/api/sessions/${session.id}/queue`);

    const ids = [(first.body as { messageId: string }).messageId, (second.body as { messageId: string }).messageId];
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ status: "cleared", cancelled: 2, messageIds: ids });
    expect(events).toEqual([
      { event: "queue:updated", data: expect.objectContaining({ sessionId: session.id, depth: 0, withdrawnMessageIds: ids }) },
    ]);
    // The running turn's bubble stays; the two that never ran leave the transcript.
    const texts = await transcriptTexts(context, session.id);
    expect(texts).toContain("running turn");
    expect(texts).not.toContain("clear me one");
    expect(texts).not.toContain("clear me two");
    expect(await parkedRows(context, session.id)).toEqual([]);

    releaseNext();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(prompts).toEqual(["running turn"]);
  });

  it("leaves an internal callback row, and the message it carries, in place", async () => {
    const { context, session, events, releaseNext } = await runningInterruptibleSession("clear-internal");
    await send(context, session.id, "operator parked", { delivery: "queue" });
    const callbackMessageId = registry.insertMessage(session.id, "notification", "child finished");
    registry.enqueueQueueItem(session.id, session.sessionKey, "callback prompt", { internal: true, messageId: callbackMessageId });
    events.length = 0;

    const cleared = await request(context, "DELETE", `/api/sessions/${session.id}/queue`);

    expect(cleared.body).toMatchObject({ status: "cleared", cancelled: 1 });
    expect(events).toHaveLength(1);
    expect((events[0].data as { withdrawnMessageIds: string[] }).withdrawnMessageIds).toHaveLength(1);
    expect((events[0].data as { withdrawnMessageIds: string[] }).withdrawnMessageIds).not.toContain(callbackMessageId);
    expect(await transcriptTexts(context, session.id)).not.toContain("operator parked");
    expect(await transcriptTexts(context, session.id)).toContain("child finished");
    expect(registry.listAllPendingQueueItems().map((item) => item.prompt)).toEqual(["callback prompt"]);
    releaseNext();
  });

  it("names no messages when nothing was parked", async () => {
    const { context, session, events, releaseNext } = await runningInterruptibleSession("clear-empty");
    events.length = 0;

    const cleared = await request(context, "DELETE", `/api/sessions/${session.id}/queue`);

    expect(cleared.body).toEqual({ status: "cleared", cancelled: 0 });
    expect(events).toEqual([{ event: "queue:updated", data: { sessionId: session.id, sessionKey: session.sessionKey, depth: 0 } }]);
    releaseNext();
  });
});

describe("POST /api/sessions/:id/queue/send-now (all)", () => {
  it("interrupts the running turn and sends every queued message as one turn, in queue order", async () => {
    const { context, queue, session, prompts, kills, releaseNext } = await runningInterruptibleSession("force-all");
    await send(context, session.id, "first queued", { delivery: "queue" });
    await send(context, session.id, "second queued", { delivery: "queue" });
    expect(kills).toEqual([]);

    const forced = await request(context, "POST", `/api/sessions/${session.id}/queue/send-now`, {});

    expect(forced.status).toBe(200);
    expect(forced.body).toMatchObject({ status: "sent-now", count: 2 });
    expect(kills).toHaveLength(1);
    await eventually(() => expect(prompts[1]).toContain("first queued\n\nsecond queued"));
    expect(await parkedRows(context, session.id)).toEqual([]);
    releaseNext();
    await eventually(() => expect(queue.getPendingCount(session.sessionKey)).toBe(0));
    expect(prompts).toHaveLength(2);
  });

  it("folds into the first message that recorded its payload, leaving a row without one to run on its own", async () => {
    const { context, queue, session, prompts, releaseNext } = await runningInterruptibleSession("force-all-no-payload");
    // A row with no recorded payload, as a delegation brief's is, parked first.
    const brief = registry.enqueueQueueItem(session.id, session.sessionKey, "brief");
    void queue.enqueue(session.sessionKey, async () => { prompts.push("brief"); }, brief);
    await send(context, session.id, "first queued", { delivery: "queue" });
    await send(context, session.id, "second queued", { delivery: "queue" });

    await request(context, "POST", `/api/sessions/${session.id}/queue/send-now`, {});

    await eventually(() => expect(prompts.slice(1)).toEqual(["brief", expect.stringContaining("first queued\n\nsecond queued")]));
    releaseNext();
    await eventually(() => expect(queue.getPendingCount(session.sessionKey)).toBe(0));
    expect(prompts).toHaveLength(3);
  });

  it("refuses while the queue is paused, leaving the running turn alone", async () => {
    const { context, session, kills, releaseNext } = await runningInterruptibleSession("force-paused");
    await send(context, session.id, "held", { delivery: "queue" });
    await request(context, "POST", `/api/sessions/${session.id}/queue/pause`, {});

    const refused = await request(context, "POST", `/api/sessions/${session.id}/queue/send-now`, {});
    const held = (await parkedRows(context, session.id))[0]!;
    const refusedOne = await request(context, "POST", `/api/sessions/${session.id}/queue/${held.id}/send-now`, {});
    // An interrupting message waits too: nothing would drain behind the cut.
    const urgent = await send(context, session.id, "urgent while paused", { delivery: "now" });

    expect(refused.status).toBe(409);
    expect(refusedOne.status).toBe(409);
    expect(urgent.status).toBe(200);
    expect(kills).toEqual([]);
    expect((await parkedRows(context, session.id)).map((row) => row.prompt)).toEqual(["held", "urgent while paused"]);
    await request(context, "POST", `/api/sessions/${session.id}/queue/resume`, {});
    releaseNext();
    releaseNext();
    releaseNext();
  });

  it("refuses an agent session, leaving the running turn and the parked messages alone", async () => {
    const { context, session, prompts, kills, releaseNext } = await runningInterruptibleSession("force-agent");
    await send(context, session.id, "first parked", { delivery: "queue" });
    await send(context, session.id, "second parked", { delivery: "queue" });
    const before = await parkedRows(context, session.id);
    const other = createParent("force-agent-other");

    const refused = await request(context, "POST", `/api/sessions/${session.id}/queue/send-now`, {}, {
      host: "gateway.test",
      "content-type": "application/json",
      [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
      [CALLER_SESSION_HEADER]: other.id,
      [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(other.id),
    });

    expect(refused.status).toBe(403);
    expect(kills).toEqual([]);
    expect(await parkedRows(context, session.id)).toEqual(before);
    expect(prompts).toEqual(["running turn"]);
    releaseNext();
    releaseNext();
    releaseNext();
  });

  it("does not interrupt when nothing is queued", async () => {
    const { context, session, kills } = await runningInterruptibleSession("force-none");
    const forced = await request(context, "POST", `/api/sessions/${session.id}/queue/send-now`, {});
    expect(forced.status).toBe(200);
    expect(forced.body).toMatchObject({ status: "sent-now", count: 0 });
    expect(kills).toEqual([]);
  });
});
