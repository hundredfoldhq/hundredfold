import { describe, expect, it } from "vitest";
import {
  connectorMessage, connectorStub, createTestHome, engineResult, eventually, scriptedEngine, testConfig,
} from "../../sessions/__tests__/helpers/turn-parity-harness.js";
import { makePrivate } from "./private-boards-fixture.js";

/** FR-073, research R15: connectors are the operator's, so a session a connector message reaches acts for them. */

createTestHome("hundredfold-private-connector-");
const registry = await import("../../sessions/registry.js");
const db = (await import("../../shared/db.js")).initDb();
const { SessionManager } = await import("../../sessions/manager.js");
const { CONNECTOR_REQUESTER, requesterOf } = await import("../privacy/requesters.js");
const { Visibility } = await import("../privacy/readable.js");
const { createWorkItem } = await import("../../work-items/store.js");

const manager = () => new SessionManager(testConfig(),
  new Map([["claude", scriptedEngine("claude", [engineResult({ result: "ok", sessionId: "t" }), engineResult({ result: "ok", sessionId: "t" })]) as never]]), "boot");

const settled = (id: string) => eventually(() => registry.getSession(id)?.status === "idle");

describe("a connector session", () => {
  it("acts for the operator and reads their personal Todo", async () => {
    makePrivate(db, "personal", { personalOwner: "@operator" });
    const todo = createWorkItem({ title: "tax return", department: "personal", createdBy: "operator" });
    const routed = await manager().route(connectorMessage("stub:personal", "what is due?"), connectorStub(), { requester: CONNECTOR_REQUESTER });
    await settled(routed!.sessionId);
    expect(requesterOf(db, routed!.sessionId)).toMatchObject({ person: "@operator", source: "connector", scopeBoard: null });
    expect(new Visibility(db, { kind: "session", sessionId: routed!.sessionId, employee: null }).canReadTodo(todo.id)).toBe(true);
  });

  it("gains a requester on its next message when it was opened before requesters", async () => {
    const router = manager();
    const first = await router.route(connectorMessage("stub:old", "hello"), connectorStub());
    await settled(first!.sessionId);
    expect(requesterOf(db, first!.sessionId)).toBeUndefined();
    await router.route(connectorMessage("stub:old", "again"), connectorStub(), { requester: CONNECTOR_REQUESTER });
    await settled(first!.sessionId);
    expect(requesterOf(db, first!.sessionId)?.person).toBe("@operator");
  });

  it("does not hand the operator to a session something else opened", async () => {
    const router = manager();
    const cron = { ...connectorMessage("cron:digest", "tick"), source: "cron" };
    const first = await router.route(cron, connectorStub());
    await settled(first!.sessionId);
    await router.route(connectorMessage("cron:digest", "reply"), connectorStub(), { requester: CONNECTOR_REQUESTER });
    await settled(first!.sessionId);
    expect(requesterOf(db, first!.sessionId)).toBeUndefined();
  });

  it("is not what a cron or board-walk turn is: routed with no requester, it acts for nobody", async () => {
    const routed = await manager().route(connectorMessage("stub:cron", "tick"), connectorStub());
    await settled(routed!.sessionId);
    expect(requesterOf(db, routed!.sessionId)).toBeUndefined();
  });
});
