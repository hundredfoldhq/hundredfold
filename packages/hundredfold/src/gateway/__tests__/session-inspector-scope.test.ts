import { beforeAll, describe, expect, it } from "vitest";
import { as, call, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import type { Session } from "../../shared/types.js";
import type { WorkItem } from "../../work-items/store.js";

/**
 * `GET /api/sessions/:id/inspector` for a department-scoped caller: it reads what `GET /api/sessions/:id`
 * lets it read (the route matrix checks the refusals), and the inspector names no Todo outside its
 * department, not even by title (the gate's redactor would hide the id and keep the title).
 */

let peer: Session;
let inside: WorkItem;
let outside: WorkItem;
let self: Session;

beforeAll(async () => {
  const { workItems } = await startScopedHarness();
  const coo = await sessionOf(null);
  self = await sessionOf("side-dev", { parentSessionId: coo.id });
  peer = await sessionOf("side-qa");
  inside = workItems.createWorkItem({ title: "inside the department", department: "side-project", assignee: "side-qa" });
  outside = workItems.createWorkItem({ title: "a title from elsewhere", department: "engineering", assignee: "eng-dev" });
  // A link across the boundary is refused today; an event left from before the session was bound is not.
  workItems.appendWorkItemEvent({ workItemId: outside.id, kind: "delegation_landed", actor: "operator", detail: { sessionId: peer.id, via: "delegation" } });
  workItems.linkSession(inside.id, peer.id, "operator", "execute");
}, 60_000);

describe("the inspector for a department-scoped caller", () => {
  it("lists only the department's Todos", async () => {
    const scoped = await as(self.id)("GET", `/api/sessions/${peer.id}/inspector`);
    expect(scoped.status).toBe(200);
    expect(scoped.body.todos.main).toMatchObject({ id: inside.id });
    expect(scoped.body.todos.others).toEqual([]);
    expect(JSON.stringify(scoped.body)).not.toContain("a title from elsewhere");
  });

  it("lists every linked Todo for the operator", async () => {
    const operator = await call("GET", `/api/sessions/${peer.id}/inspector`);
    expect(operator.body.todos.main).toMatchObject({ id: inside.id });
    expect(operator.body.todos.others).toEqual([{ id: outside.id, title: "a title from elsewhere", status: expect.any(String) }]);
  });
});
