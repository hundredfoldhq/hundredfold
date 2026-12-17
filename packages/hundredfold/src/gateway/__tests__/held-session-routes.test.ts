import { afterEach, describe, expect, it } from "vitest";
import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { ownerVisibility } from "../../accounts/member-visibility.js";
import { createSession, deleteSession } from "../../sessions/registry.js";
import { attachPtyWebSocket } from "../pty-ws.js";
import { hidePrivateSession } from "../private-session-gate.js";
import { personSlots } from "../../calendar/privacy/readable.js";
import { controls, FakeEngine, FakeWebSocket, settle } from "./helpers/pty-ws-fakes.js";

/** What nobody may do to a held chat: look into its terminal, or copy it. */

const made: string[] = [];
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); });
const chat = (held: boolean) => {
  const person = memberIdentity(createUser(initDb(), { email: `route-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  const created = createSession({ engine: "claude", source: "web", sourceRef: `route-${Math.random()}`, ...(held ? { held: { person, toolset: "held-chat" as const, tools: ["held_check"] } } : {}) });
  made.push(created.id);
  return created.id;
};

describe("a held chat's terminal view", () => {
  it("is closed to everybody, and nothing is started or typed", async () => {
    const id = chat(true);
    const ws = new FakeWebSocket();
    const engine = new FakeEngine();
    attachPtyWebSocket(ws as never, id, engine, { reader: () => ({ kind: "person", slots: personSlots(initDb(), undefined) }) });
    await settle();
    expect(ws.closed).toBe(true);
    expect(controls(ws)[0]).toMatchObject({ type: "error", recoverable: false });
    ws.receive({ type: "stdin", data: "anything" });
    ws.receive({ type: "input", data: "x" });
    expect(engine.spawnCalls).toEqual([]);
    expect(engine.started).toBe(false);
  });

  it("stays open for an ordinary chat", async () => {
    const id = chat(false);
    const ws = new FakeWebSocket();
    attachPtyWebSocket(ws as never, id, new FakeEngine(), { reader: () => ({ kind: "person", slots: personSlots(initDb(), undefined) }) });
    await settle();
    expect(ws.closed).toBe(false);
    ws.close();
  });
});

describe("copying a held chat", () => {
  const route = (id: string) => ({ method: "POST", pathname: `/api/sessions/${id}/duplicate`, url: new URL(`http://x/api/sessions/${id}/duplicate`) });
  const reader = () => ownerVisibility(initDb(), OPERATOR_ASSIGNEE);

  it("is refused: the route does not find the chat", () => {
    const id = chat(true);
    const asked = route(id);
    hidePrivateSession(asked as never, reader);
    expect(asked.url.pathname).not.toContain(id);
  });

  it("is left alone for an ordinary chat", () => {
    const id = chat(false);
    const asked = route(id);
    hidePrivateSession(asked as never, reader);
    expect(asked.url.pathname).toContain(id);
  });
});

describe("the gateway's own handover call from a held chat's server", () => {
  it("is not a write a session carrying private content is refused: it carries no words", async () => {
    const { WRITES_BY_KIND, WRITES_BY_REFUSED_ROUTE } = await import("../private-mark-rules.js");
    expect(WRITES_BY_REFUSED_ROUTE["/api/internal/held/tools-served"]).toBe(WRITES_BY_KIND.pass);
  });
});
