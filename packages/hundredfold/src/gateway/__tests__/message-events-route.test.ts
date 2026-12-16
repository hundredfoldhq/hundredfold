import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, call, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { initDb } from "../../shared/db.js";
import type { Session } from "../../shared/types.js";

/**
 * What `POST /api/sessions/:id/message` writes down about who sent a message to whom, over the real handler. Names are
 * invented; the org is the scoped-caller fixture.
 */

let target: Session;
let sender: Session;

const kinds = () => initDb().prepare("SELECT session_id AS sessionId, kind FROM message_events ORDER BY id").all();

beforeAll(async () => {
  await startScopedHarness();
  target = await sessionOf(null);
  sender = await sessionOf(null);
});

beforeEach(() => { initDb().exec("DELETE FROM message_events"); });

describe("POST /api/sessions/:id/message", () => {
  it("writes an operator's message down as operator to agent", async () => {
    const sent = await call("POST", `/api/sessions/${target.id}/message`, { message: "hello" });
    expect(sent.status).toBe(200);
    expect(kinds()).toEqual([{ sessionId: target.id, kind: "operatorToAgent" }]);
  });

  it("writes another session's message down as agent to agent, and a repeat of it once", async () => {
    const first = await as(sender.id)("POST", `/api/sessions/${target.id}/message`, { message: "hello from a peer" });
    expect(first.status).toBe(200);
    const again = await as(sender.id)("POST", `/api/sessions/${target.id}/message`, { message: "hello from a peer" });
    expect(again.body.status).toBe("duplicate");
    expect(kinds()).toEqual([{ sessionId: target.id, kind: "agentToAgent" }]);
  });

  it("writes a send the guards refuse down as not delivered, against the sender,", async () => {
    const refused = await as(sender.id)("POST", `/api/sessions/${sender.id}/message`, { message: "to myself" });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(kinds()).toEqual([{ sessionId: sender.id, kind: "notDelivered" }]);
  });
});
