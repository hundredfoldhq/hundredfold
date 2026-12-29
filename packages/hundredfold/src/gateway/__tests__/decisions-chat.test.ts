import { beforeAll, describe, expect, it, vi } from "vitest";
import { cardEnvelope } from "../../decisions/cards.js";
import { decisionTestHome, loadDecisionHarness } from "./decision-harness.js";

decisionTestHome();

const sent = vi.hoisted(() => [] as string[]);
vi.mock("../../sessions/callbacks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/callbacks.js")>();
  return { ...actual, deliverClaimedSessionDelivery: async (id: string) => { sent.push(id); return "accepted" as const; } };
});

let h: Awaited<ReturnType<typeof loadDecisionHarness>>;
beforeAll(async () => { h = await loadDecisionHarness(); });

describe("a decision asked in the asker's own chat", () => {
  it("is put as a card, answered once by the operator, and delivered to the asker", async () => {
    const asker = h.employeeSession("alpha");
    const asked = await h.ask(asker.id);
    expect(asked.status).toBe(201);
    const id = asked.body.decision.id as string;
    expect(id).toMatch(/^dec_[0-9a-f]{12}$/);
    expect(asked.body.decision.state).toBe("open");

    const card = h.registry.getMessages(asker.id).flatMap((m) => m.blocks ?? []).find((b) => b.id === id);
    expect(card?.type).toBe("decision");
    expect(card?.status).toBe("waiting");

    const answered = await h.answer(id, { option: 2 });
    expect(answered.status).toBe(200);
    expect(answered.body.decision.answer).toMatchObject({ option: 2, label: "Affected tenants first", by: "operator", surface: "chat" });
    const rows = h.deliveries(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target_session_id: asker.id, source_kind: "session", source_id: asker.id, delivery_kind: "decision-answer" });
    const payload = JSON.parse(rows[0].payload);
    expect(payload.message).toContain(`Decision ${id} answered by the operator (chat): 2 · Affected tenants first.`);
    expect(payload.reachRunningTurn).toBe(true);
    expect(payload.block.block.status).toBe("done");
    expect(sent).toContain(rows[0].id);
  });

  it("takes the card patch again harmlessly: the delivery carries it and the answer already wrote it", async () => {
    const asker = h.employeeSession("alpha");
    const id = (await h.ask(asker.id)).body.decision.id as string;
    const open = h.registry.getMessages(asker.id).flatMap((m) => m.blocks ?? []).find((b) => b.id === id)!;
    await h.answer(id, { option: 1 });
    const cardNow = () => h.registry.getMessages(asker.id).flatMap((m) => m.blocks ?? []).filter((b) => b.id === id);
    const [resolved] = cardNow();
    expect(resolved).toMatchObject({ status: "done", version: 2 });
    // The delivery's own copy of the patch, applied once more.
    const delivered = JSON.parse(h.deliveries(id)[0].payload).block;
    h.registry.applyBlockEnvelope(asker.id, delivered);
    // A late put of the open card (a lower version) cannot reopen it.
    h.registry.applyBlockEnvelope(asker.id, cardEnvelope("put", open.payload as never, open.version));
    expect(cardNow()).toEqual([resolved]);
  });
});
