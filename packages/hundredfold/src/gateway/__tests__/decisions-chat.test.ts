import { beforeAll, describe, expect, it, vi } from "vitest";
import { decisionTestHome, loadDecisionHarness, sessionHeaders } from "./decision-harness.js";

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
});
