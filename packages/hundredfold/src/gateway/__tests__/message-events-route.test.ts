import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wireHeader } from "../../shared/wire-names.js";
import { as, call, context, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { initDb } from "../../shared/db.js";
import type { Employee, Session } from "../../shared/types.js";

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

  it("writes the first message of a new chat as operator to agent, and a session's brief to a session it spawns as agent to agent", async () => {
    const mine = await call("POST", "/api/sessions", { prompt: "start a chat" });
    expect(mine.status).toBe(201);
    const spawned = await as(sender.id)("POST", "/api/sessions", { prompt: "do a part of this", parentSessionId: sender.id });
    expect(spawned.status).toBe(201);
    expect(kinds()).toEqual([{ sessionId: mine.body.id ?? mine.body.sessionId, kind: "operatorToAgent" }, { sessionId: spawned.body.id ?? spawned.body.sessionId, kind: "agentToAgent" }]);
  });

  it("writes the first message of a chat an app's page starts as system to agent, as an app's server side does", async () => {
    const started = await call("POST", "/api/sessions", { prompt: "start a chat" }, { [wireHeader("caller-kind")]: "page" });
    expect(started.status).toBe(201);
    expect(kinds()).toEqual([{ sessionId: started.body.id, kind: "systemToAgent" }]);
  });
});

describe("the other ways a session is given something, or gives something", () => {
  const kindsIn = (sessionId: string) => (kinds() as Array<{ sessionId: string; kind: string }>).filter((row) => row.sessionId === sessionId).map((row) => row.kind);

  it("writes a delegation's brief down as agent to agent, and the operator's own delegation as operator to agent", async () => {
    const brief = { employee: "eng-dev", task: "Check the fixtures." };
    const delegated = await as(sender.id)("POST", "/api/delegations", { ...brief, title: "Fixture check" });
    const mine = await call("POST", "/api/delegations", { ...brief, title: "Another check" });
    expect([delegated.status, mine.status]).toEqual([201, 201]);
    expect(kindsIn(delegated.body.sessionId)[0]).toBe("agentToAgent");
    expect(kindsIn(mine.body.sessionId)[0]).toBe("operatorToAgent");
  });

  it("writes a Todo's start prompt down as system to agent, for its Dispatcher and for an agent woken on it", async () => {
    const { createWorkItem } = await import("../../work-items/store.js");
    const { startTodoDispatcher } = await import("../todo-dispatch.js");
    const { wakeEmployeeOnTodo } = await import("../todo-employee-session.js");
    const started = startTodoDispatcher(createWorkItem({ title: "Start me", source: "human" }), context);
    expect(started.ok).toBe(true);
    expect(kindsIn((started as { body: { sessionId: string } }).body.sessionId)[0]).toBe("systemToAgent");

    const item = createWorkItem({ title: "Wake target", source: "human" });
    const woken = wakeEmployeeOnTodo(context, {
      workItemId: item.id, title: item.title, message: "Look at this.", displayMessage: "Look at this.", deliveryKind: "todo-mention", sourceId: item.id, sourceAttempt: "wake-1",
      role: "consult", actor: "operator", employee: { name: "eng-dev", displayName: "eng-dev", department: "engineering", rank: "employee", engine: "claude", model: "opus", persona: "Works on engineering." } as Employee,
    } as Parameters<typeof wakeEmployeeOnTodo>[1]);
    expect(woken).toMatchObject({ ok: true, started: true });
    expect(kindsIn((woken as unknown as { session: Session }).session.id)[0]).toBe("systemToAgent");
  });

  it("writes a file an agent pushes into its chat down as a reply", async () => {
    const pushed = await call("POST", `/api/sessions/${target.id}/attachments`, { content: Buffer.from("notes").toString("base64"), filename: "notes.txt", text: "Here it is" });
    expect(pushed.status).toBe(201);
    expect(kindsIn(target.id)).toEqual(["agentToOperator"]);
  });
});
