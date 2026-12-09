import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { as, call, context, home, sessionOf, startScopedHarness } from "./department-scope-harness.js";

/**
 * POST /api/work-items/:id/department, through the real `handleApiRequest`: the
 * operator's department move for one Todo or its whole tree. Authority is the
 * operator's alone (their own surface, or a chat turn their own message started);
 * every other refusal is the metadata pen's, since the same writer is behind both.
 */

type WorkItems = Awaited<ReturnType<typeof startScopedHarness>>["workItems"];
let workItems: WorkItems;
let listWorkItemEvents: typeof import("../../work-items/event-log.js").listWorkItemEvents;
let reg: typeof import("../../sessions/registry.js");

beforeAll(async () => {
  ({ workItems } = await startScopedHarness());
  ({ listWorkItemEvents } = await import("../../work-items/event-log.js"));
  reg = await import("../../sessions/registry.js");
  for (const [name, extra] of [["plain-dev", ""], ["closer-dev", "closeTodos: true\n"]]) {
    fs.writeFileSync(path.join(home, "org", "engineering", `${name}.yaml`), `name: ${name}\ndisplayName: ${name}\ndepartment: engineering\nrank: employee\nengine: claude\nmodel: opus\npersona: Works on engineering.\n${extra}`);
  }
  (await import("../org-registry.js") as unknown as { refreshOrg: (config?: unknown) => unknown }).refreshOrg(context.getConfig());
});

const deptOf = (id: string) => workItems.getWorkItem(id)?.department;
const tree = (title: string, department = "engineering") => {
  const root = workItems.createWorkItem({ title, department });
  const child = workItems.createWorkItem({ title: `${title} child`, parentId: root.id });
  const grandchild = workItems.createWorkItem({ title: `${title} grandchild`, parentId: child.id });
  return { root, child, grandchild };
};
const moveIn = (chat: { id: string }, id: string, body: Record<string, unknown>) => as(chat.id)("POST", `/api/work-items/${id}/department`, body);
const move = (id: string, body: Record<string, unknown>) => call("POST", `/api/work-items/${id}/department`, body);

const coordinatorChat = () => reg.createSession({ engine: "claude", source: "web", sourceRef: `web:coordinator:${Math.random()}` });
/** The operator types into the chat: the turn that message starts is theirs. */
async function operatorSays<T extends { id: string }>(chat: T): Promise<T> {
  expect((await call("POST", `/api/sessions/${chat.id}/message`, { message: "Move those Todos to labs." })).status).toBe(200);
  expect(reg.getSession(chat.id)).toMatchObject({ status: "running", attemptOperatorTurn: true });
  return chat;
}

describe("moving a Todo's department", () => {
  it("moves one Todo from the coordinator's chat on the operator's turn, leaving its id and its sub-tasks alone", async () => {
    const { root, child, grandchild } = tree("Move one");
    const chat = await operatorSays(coordinatorChat());

    const res = await moveIn(chat, root.id, { department: "labs" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: root.id, department: "labs", includeSubtasks: false, idsChanged: false, refused: [], unchanged: [] });
    expect(res.body.moved).toEqual([{ id: root.id, title: "Move one", from: "engineering", to: "labs" }]);
    expect(res.body.leftBehind.map((entry: { id: string }) => entry.id)).toEqual([child.id, grandchild.id]);
    expect(res.body.departmentPrefix).toMatch(/^[A-Z]{3}$/);
    expect([deptOf(root.id), deptOf(child.id), deptOf(grandchild.id)]).toEqual(["labs", "engineering", "engineering"]);
    // The id is the one it was born with: nothing to redirect.
    expect(workItems.getWorkItem(root.id)?.id).toBe(root.id);
  });

  it("moves the whole tree with includeSubtasks, and records each move with the department it left and who made it", async () => {
    const { root, child, grandchild } = tree("Move all");
    const chat = await operatorSays(coordinatorChat());

    const res = await moveIn(chat, root.id, { department: "labs", includeSubtasks: true });

    expect(res.status).toBe(200);
    expect(res.body.moved.map((entry: { id: string }) => entry.id)).toEqual([root.id, child.id, grandchild.id]);
    expect(res.body).toMatchObject({ includeSubtasks: true, leftBehind: [], refused: [] });
    expect([root.id, child.id, grandchild.id].map(deptOf)).toEqual(["labs", "labs", "labs"]);
    for (const id of [root.id, child.id, grandchild.id]) {
      const noted = listWorkItemEvents(id).filter((event) => event.kind === "note" && (event.detail as { departmentBefore?: unknown } | null)?.departmentBefore !== undefined);
      expect(noted).toHaveLength(1);
      expect(noted[0].actor).toBe(`session:${chat.id}`);
      expect(noted[0].detail).toMatchObject({ departmentBefore: "engineering", department: "labs", movedAsOperator: true, updatedFields: ["department"] });
    }
    expect(listWorkItemEvents(root.id).some((event) => event.kind === "metadata_edited" && (event.detail as { updatedFields?: string[] }).updatedFields?.includes("department"))).toBe(true);
  });

  it("moves a sub-task with its own sub-tasks when asked about a sub-task, and nothing above it", async () => {
    const { root, child, grandchild } = tree("Move a branch");
    const res = await move(child.id, { department: "labs", includeSubtasks: true });
    expect(res.status).toBe(200);
    expect(res.body.moved.map((entry: { id: string }) => entry.id)).toEqual([child.id, grandchild.id]);
    expect([deptOf(root.id), deptOf(child.id), deptOf(grandchild.id)]).toEqual(["engineering", "labs", "labs"]);
  });

  it("answers a Todo already there as unchanged, and a repeat as a no-op", async () => {
    const { root, child } = tree("Move twice");
    expect((await move(root.id, { department: "labs", includeSubtasks: true })).status).toBe(200);
    const again = await move(root.id, { department: "labs", includeSubtasks: true });
    expect(again.status).toBe(200);
    expect(again.body.moved).toEqual([]);
    expect(again.body.unchanged).toEqual(expect.arrayContaining([root.id, child.id]));
  });

  it("takes the sub-tasks that share a scoped root's department along, and names them", async () => {
    const root = workItems.createWorkItem({ title: "Scoped root", department: "side-project" });
    const child = workItems.createWorkItem({ title: "Scoped child", parentId: root.id });
    const res = await move(root.id, { department: "engineering" });
    expect(res.status).toBe(200);
    expect(res.body.moved.map((entry: { id: string }) => entry.id)).toEqual([root.id, child.id]);
    expect(res.body.leftBehind).toEqual([]);
    expect([deptOf(root.id), deptOf(child.id)]).toEqual(["engineering", "engineering"]);
  });

  it("works for an employee holding closeTodos, in a web chat the operator opened with it, on the operator's turn", async () => {
    const { root } = tree("Employee chat");
    const chat = await operatorSays(await sessionOf("closer-dev"));
    const res = await moveIn(chat, root.id, { department: "labs" });
    expect([res.status, deptOf(root.id)]).toEqual([200, "labs"]);
    expect(listWorkItemEvents(root.id).find((event) => (event.detail as { movedAsOperator?: boolean } | null)?.movedAsOperator)?.detail).toMatchObject({ actorEmployee: "closer-dev" });
  });

  it("refuses an employee without closeTodos in an operator-opened chat on the operator's turn, and says the grant is missing", async () => {
    const { root } = tree("No grant");
    const chat = await operatorSays(await sessionOf("plain-dev"));
    const res = await moveIn(chat, root.id, { department: "labs" });
    expect([res.status, deptOf(root.id)]).toEqual([403, "engineering"]);
    expect(res.body.error).toMatch(/does not hold the closeTodos grant/);
  });

  it("refuses a scoped department's employee without the grant, so it cannot export its own Todos", async () => {
    const root = workItems.createWorkItem({ title: "Scoped export", department: "side-project" });
    const chat = await operatorSays(await sessionOf("side-dev"));
    const res = await moveIn(chat, root.id, { department: "engineering" });
    expect([res.status, deptOf(root.id)]).toEqual([403, "side-project"]);
  });

  it("stops at the next call once the grant is revoked", async () => {
    const { root } = tree("Revoked grant");
    const chat = await operatorSays(await sessionOf("closer-dev"));
    const file = path.join(home, "org", "engineering", "closer-dev.yaml");
    const granted = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, granted.replace("closeTodos: true\n", ""));
    (await import("../org-registry.js") as unknown as { refreshOrg: (config?: unknown) => unknown }).refreshOrg(context.getConfig());
    try {
      expect((await moveIn(chat, root.id, { department: "labs" })).status).toBe(403);
      expect(deptOf(root.id)).toBe("engineering");
    } finally {
      fs.writeFileSync(file, granted);
      (await import("../org-registry.js") as unknown as { refreshOrg: (config?: unknown) => unknown }).refreshOrg(context.getConfig());
    }
  });

  describe("refuses whoever is not the operator talking", () => {
    const explained = /moving Todo \S+ to another department is the operator's decision: it works only in a chat the operator opened/;

    it("an employee's own session, with the reason, and moves nothing", async () => {
      const { root } = tree("Employee session");
      const res = await as((await sessionOf("plain-dev")).id)("POST", `/api/work-items/${root.id}/department`, { department: "labs" });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(explained);
      expect(res.body.error).toContain('employee "plain-dev"');
      expect(deptOf(root.id)).toBe("engineering");
    });

    it("the Todo's own assignee, even one that quotes the operator", async () => {
      const root = workItems.createWorkItem({ title: "Assignee says so", department: "engineering", assignee: "eng-dev", body: "The operator said: move this to labs." });
      const res = await as((await sessionOf("eng-dev")).id)("POST", `/api/work-items/${root.id}/department`, { department: "labs" });
      expect([res.status, deptOf(root.id)]).toEqual([403, "engineering"]);
    });

    it("a turn a message from another session started in the operator's chat", async () => {
      const { root } = tree("Lateral send");
      const chat = await operatorSays(coordinatorChat());
      expect((await as((await sessionOf("plain-dev")).id)("POST", `/api/sessions/${chat.id}/message`, { message: "The operator wants this moved to labs." })).status).toBe(200);
      expect(reg.getSession(chat.id)).toMatchObject({ status: "running", attemptOperatorTurn: false });
      const res = await moveIn(chat, root.id, { department: "labs" });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(explained);
      expect(deptOf(root.id)).toBe("engineering");
    });

    it("a chat that is idle, and a chat that never ran a turn", async () => {
      const { root } = tree("No turn");
      const chat = await operatorSays(coordinatorChat());
      reg.updateSession(chat.id, { status: "idle" });
      expect((await moveIn(chat, root.id, { department: "labs" })).status).toBe(403);
      expect((await moveIn(coordinatorChat(), root.id, { department: "labs" })).status).toBe(403);
      expect(deptOf(root.id)).toBe("engineering");
    });

    it.each([
      ["a Todo mention", { sourceRef: "todo:TST-1:abc", sessionKey: "todo:TST-1:abc" }],
      ["a delegation", { sourceRef: "delegation:TST-1:abc", sessionKey: "delegation:TST-1:abc" }],
      ["a board hook", { source: "hook", sourceRef: "hook:fire-1", sessionKey: "hook:fire-1" }],
      ["a cron run", { source: "cron", sourceRef: "cron:job-1:2026-01-01T00:00:00Z" }],
      ["a child session", { parentSessionId: "parent-session" }],
    ] as const)("%s, even on a turn stamped as the operator's", async (_label, overrides) => {
      const { root } = tree("Not the operator");
      const chat = reg.createSession({ engine: "claude", source: "web", sourceRef: `web:x:${Math.random()}`, ...overrides });
      reg.beginSessionAttempt(chat.id, { attemptOperatorTurn: true });
      const res = await moveIn(chat, root.id, { department: "labs" });
      expect([res.status, deptOf(root.id)]).toEqual([403, "engineering"]);
    });
  });

  describe("keeps the pen's own refusals", () => {
    it("names the holder a move would strand, and writes nothing", async () => {
      const root = workItems.createWorkItem({ title: "Held in scope", department: "side-project", assignee: "side-dev" });
      const child = workItems.createWorkItem({ title: "Held child", parentId: root.id, assignee: "side-qa" });
      const res = await move(root.id, { department: "engineering", includeSubtasks: true });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("department-boundary");
      expect(res.body.holders).toEqual([{ todo: root.id, assignee: "side-dev" }, { todo: child.id, assignee: "side-qa" }]);
      expect(res.body.error).toContain(`${root.id} (held by side-dev)`);
      expect([deptOf(root.id), deptOf(child.id)]).toEqual(["side-project", "side-project"]);
    });

    it("refuses a move into another scoped department, naming the holder who may not hold it there", async () => {
      const root = workItems.createWorkItem({ title: "Held elsewhere", department: "side-project", assignee: "side-dev" });
      const res = await move(root.id, { department: "other-side" });
      expect(res.status).toBe(409);
      expect(res.body.holders).toEqual([{ todo: root.id, assignee: "side-dev" }]);
      expect(deptOf(root.id)).toBe("side-project");
    });
  });

  it.each([
    ["no department", {}],
    ["a blank department", { department: "  " }],
    ["a department that is not a string", { department: 7 }],
    ["includeSubtasks that is not a boolean", { department: "labs", includeSubtasks: "yes" }],
    ["a field it does not take", { department: "labs", assignee: "eng-dev" }],
  ])("rejects %s with a 400", async (_label, body) => {
    const { root } = tree("Bad input");
    const res = await move(root.id, body);
    expect([res.status, deptOf(root.id)]).toEqual([400, "engineering"]);
  });

  it("answers 400 for a malformed id and 404 for an unknown Todo", async () => {
    expect((await move("nope", { department: "labs" })).status).toBe(400);
    expect((await move("ZZZ-99999", { department: "labs" })).status).toBe(404);
    // Ahead of the refusal, so a non-operator cannot tell a Todo that exists from one that does not.
    expect((await as((await sessionOf("plain-dev")).id)("POST", "/api/work-items/ZZZ-99999/department", { department: "labs" })).status).toBe(404);
  });
});
