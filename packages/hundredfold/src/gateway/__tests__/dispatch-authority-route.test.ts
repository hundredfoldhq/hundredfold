import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  ensureSessionCapability,
} from "../../mcp/identity.js";
import { call, startRouteHarness, stopRouteHarness, type Registry, type WorkItems } from "./todo-route-harness.js";

/**
 * Who may start the Dispatcher on a Todo.
 *
 * A session that creates an unassigned Todo has standing to dispatch it, by an
 * existing rule rather than a new exception — the approval route resolves an
 * unassigned Todo's owner to the employee behind its source session. An
 * assignee on the Todo becomes the owner instead, so the creating session
 * loses standing once it is assigned to someone else.
 */

let registry: Registry;
let workItems: WorkItems;

function callerHeaders(sessionId: string): Record<string, string> {
  return {
    [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE,
    [CALLER_SESSION_HEADER]: sessionId,
    [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(sessionId),
  };
}

function creatorSession(sourceRef: string) {
  return registry.createSession({
    engine: "codex",
    source: "web",
    sourceRef,
    connector: "web",
    employee: "route-worker",
    prompt: "the closed rail scrolls under the header on mobile",
  });
}

beforeAll(async () => {
  ({ registry, workItems } = await startRouteHarness());
});

afterAll(async () => {
  await stopRouteHarness();
});

describe("POST /api/work-items/:id/dispatch — caller standing", () => {
  it("lets the session that created an unassigned Todo dispatch it", async () => {
    const creator = creatorSession("route-worker:creator-1");
    const item = workItems.createWorkItem({
      title: "Closed rail scrolls under the board header on mobile",
      source: "session",
      sourceRef: `session:${creator.id}:idempotency:creator-1`,
      createdBy: `session:${creator.id}`,
      department: "platform",
    });

    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, {}, callerHeaders(creator.id));

    expect(response.status).toBe(201);
    expect(registry.getSession(response.body.sessionId)).toMatchObject({ employee: "todo-dispatcher" });
  });

  // The other half of the same rule: standing is what the gate checks, so a
  // session with none is still refused. Without this the test above would pass
  // just as well against no gate at all.
  it("refuses a session with no standing over the Todo, naming the employee", async () => {
    const stranger = registry.createSession({
      engine: "codex",
      source: "web",
      sourceRef: "route-worker:unrelated",
      connector: "web",
      employee: "route-worker",
      prompt: "unrelated work",
    });
    const item = workItems.createWorkItem({ title: "Not this session's Todo", source: "human" });
    const sessionsBefore = registry.countSessions();

    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, {}, callerHeaders(stranger.id));

    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/route-worker/);
    expect(response.body.error).toMatch(/dispatch/);
    expect(registry.countSessions()).toBe(sessionsBefore);
  });

  // An assignee takes ownership away from the creating session.
  it("refuses the creating session once the Todo is assigned to someone else", async () => {
    const creator = creatorSession("route-worker:creator-2");
    const item = workItems.createWorkItem({
      title: "Assigned away from its creator",
      source: "session",
      sourceRef: `session:${creator.id}:idempotency:creator-2`,
      createdBy: `session:${creator.id}`,
      assignee: "todo-dispatcher",
      department: "platform",
    });

    const response = await call("POST", `/api/work-items/${item.id}/dispatch`, {}, callerHeaders(creator.id));

    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/route-worker/);
  });
});
