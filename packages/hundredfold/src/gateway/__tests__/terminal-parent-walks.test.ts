import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, sessionOf, startScopedHarness } from "./department-scope-harness.js";

// A console records the chat it was opened from as its parent. That is a link back for the operator, not a
// delegation: nothing that walks a session's children (a done Todo's archive, a Todo's session tree, a
// session's children, a search by parent) may treat the console as one.

type Harness = Awaited<ReturnType<typeof startScopedHarness>>;
let workItems: Harness["workItems"];
let registry: Harness["registry"];
let stop: () => void;

beforeAll(async () => {
  ({ workItems, registry } = await startScopedHarness());
  const { startTodoDoneArchive } = await import("../todo-done-archive.js");
  const { createBusyCheck } = await import("../../sessions/todo-archive.js");
  const pendingInMemory = () => 0;
  stop = startTodoDoneArchive({ emit: (() => {}) as never, pendingInMemory, busyCheck: createBusyCheck({ pendingInMemory }) });
});
afterAll(() => stop());

async function consoleUnder(parentSessionId: string): Promise<string> {
  const created = await call("POST", "/api/terminals", { hostId: "local", parentSessionId });
  expect(created.status).toBe(201);
  expect(created.body.parentSessionId).toBe(parentSessionId);
  return created.body.id as string;
}

describe("a console opened from an agent's Todo session", () => {
  it("is not archived when that Todo is done, while the session's own delegate is", async () => {
    const root = workItems.createWorkItem({ title: "Root", status: "executing" });
    const worker = await sessionOf("eng-dev", {});
    workItems.linkSession(root.id, worker.id, "delegation", "execute", { via: "delegation" });
    const delegate = await sessionOf("eng-dev", { parentSessionId: worker.id });
    const consoleId = await consoleUnder(worker.id);

    const done = await call("POST", `/api/work-items/${root.id}/status`, { status: "done", cascade: true });
    expect(done.status).toBe(200);

    expect(registry.getSession(worker.id)?.archivedAt).toBeTruthy();
    expect(registry.getSession(delegate.id)?.archivedAt).toBeTruthy();
    expect(registry.getSession(consoleId)?.archivedAt).toBeFalsy();
  });

  it("is not in the Todo's session tree, the session's children or a search by parent", async () => {
    const root = workItems.createWorkItem({ title: "Tree root", status: "executing" });
    const worker = await sessionOf("eng-dev", {});
    workItems.linkSession(root.id, worker.id, "delegation", "execute", { via: "delegation" });
    const delegate = await sessionOf("eng-dev", { parentSessionId: worker.id });
    const consoleId = await consoleUnder(worker.id);

    const tree = await call("GET", `/api/work-items/${root.id}/sessions?tree=1`);
    expect(tree.status).toBe(200);
    expect(JSON.stringify(tree.body)).toContain(delegate.id);
    expect(JSON.stringify(tree.body)).not.toContain(consoleId);

    const children = await call("GET", `/api/sessions/${worker.id}/children`);
    expect(children.status).toBe(200);
    const childIds = (children.body as Array<{ id: string }>).map((child) => child.id);
    expect(childIds).toEqual([delegate.id]);

    const search = await call("GET", `/api/search/sessions?parentSessionId=${worker.id}`);
    expect(search.status).toBe(200);
    expect(JSON.stringify(search.body)).toContain(delegate.id);
    expect(JSON.stringify(search.body)).not.toContain(consoleId);
  });
});

describe("a console opened under a chat that read a note", () => {
  it("is linked to nothing when whoever opens it may not read the note", async () => {
    const { clearNotes, makeNote, markNote } = await import("../../calendar/__tests__/note-marks-fixture.js");
    const db = (await import("../../shared/db.js")).initDb();
    const worker = await sessionOf("eng-dev");
    markNote(db, worker.id, makeNote(db, { owner: "user:usr_somebody_else" }));
    const created = await call("POST", "/api/terminals", { hostId: "local", parentSessionId: worker.id });
    clearNotes(db);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.parentSessionId ?? null).toBeNull();
  });
});
