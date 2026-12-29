import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useTempHome } from "../../board-hooks/__tests__/db-fixtures.js";

useTempHome("hundredfold-board-walk-project-");

/** specs/018-todo-projects, T042 (FR-013): the walk's view of a Todo names its project, and never a private board's. */

let store: typeof import("../../work-items/store.js");
let board: typeof import("../board.js");
let render: typeof import("../board-render.js");
let createProject: typeof import("../../work-items/projects.js").createProject;
let db: import("better-sqlite3").Database;
let projectId: string;
let hiddenId: string;

beforeAll(async () => {
  store = await import("../../work-items/store.js");
  board = await import("../board.js");
  render = await import("../board-render.js");
  ({ createProject } = await import("../../work-items/projects.js"));
  db = (await import("../../shared/db.js")).initDb();
  for (const slug of ["platform", "vault"]) store.ensureDepartmentRegistered(slug);
  projectId = createProject({ department: "platform", name: "Website", description: "Pages.", createdBy: "operator" }).id;
  hiddenId = createProject({ department: "vault", name: "Zebrafish", createdBy: "operator" }).id;
});

afterAll(() => db.exec("DELETE FROM board_privacy"));

const view = (id: string) => board.digestTodo(store.getWorkItem(id)!, { resolveLink: async () => { throw new Error("no links"); } });

describe("the board walk's view of a Todo", () => {
  it("carries its project, its root's for a sub-Todo, and null when there is none", async () => {
    const root = store.createWorkItem({ title: "Root", department: "platform", projectId });
    const child = store.createWorkItem({ title: "Child", parentId: root.id });
    const plain = store.createWorkItem({ title: "Plain", department: "platform" });
    const project = { ref: "platform:website", name: "Website" };
    expect((await view(root.id)).project).toEqual(project);
    expect((await view(child.id)).project).toEqual(project);
    expect((await view(plain.id)).project).toBeNull();
    expect(render.renderTodo(await view(root.id))).toContain("department platform · project platform:website (Website)");
    expect(render.renderTodo(await view(plain.id))).not.toContain("project");
    const line = (id: string) => render.boardLine(store.getWorkItem(id)!, { flagged: false, now: Date.now() });
    expect(line(child.id)).toContain(`${child.id}: Child · project platform:website (Website) · backlog since`);
    expect(line(plain.id)).not.toContain("project");
  });

  it("shows nothing of a private board's project", async () => {
    const secret = store.createWorkItem({ title: "Secret", department: "vault", projectId: hiddenId });
    const open = store.createWorkItem({ title: "Open", department: "platform" });
    const { addRelation } = await import("../../work-items/relations.js");
    addRelation(open.id, secret.id, "relates", "operator");
    db.prepare("INSERT INTO board_privacy (department, private, changed_by, changed_at) VALUES ('vault', 1, '@operator', '2026-01-01T00:00:00.000Z')").run();
    expect(board.walkableTodo(secret.id)).toBeUndefined();
    const lines = board.listOpenTodos().map((item) => render.boardLine(item, { flagged: false, now: Date.now() }));
    const todos = await Promise.all(board.listOpenTodos().map((item) => view(item.id)));
    expect(JSON.stringify([lines, todos, todos.map(render.renderTodo)])).not.toMatch(/zebrafish/i);
  });
});
