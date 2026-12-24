import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useTempHome } from "./db-fixtures.js";
import type { WorkItemEvent } from "../../work-items/store.js";

useTempHome("hundredfold-board-hooks-project-");

/** specs/018-todo-projects, T042 (FR-014): a hook's payload carries the Todo's project, on a private board as its title does. */

let store: typeof import("../../work-items/store.js");
let payload: typeof import("../payload.js");
let events: typeof import("../events.js");
let template: typeof import("../template.js");
let projectId: string;
let db: import("better-sqlite3").Database;
const seen: WorkItemEvent[] = [];

beforeAll(async () => {
  store = await import("../../work-items/store.js");
  payload = await import("../payload.js");
  events = await import("../events.js");
  template = await import("../template.js");
  const { createProject } = await import("../../work-items/projects.js");
  db = (await import("../../shared/db.js")).initDb();
  store.ensureDepartmentRegistered("platform");
  projectId = createProject({ department: "platform", name: "Website", createdBy: "operator" }).id;
  (await import("../../work-items/board-event-tap.js")).setBoardEventListener((event) => { seen.push(event); });
});

afterAll(async () => {
  db.exec("DELETE FROM board_privacy");
  (await import("../../work-items/board-event-tap.js")).setBoardEventListener(null);
});

function built(todoId: string) {
  const event = seen.find((entry) => entry.kind === "created" && entry.workItemId === todoId)!;
  return payload.buildBasePayload(event, events.boardEventName(event)!)!;
}

describe("a board hook's payload", () => {
  it("carries the project, its root's for a sub-Todo, and null when there is none", () => {
    const root = store.createWorkItem({ title: "Root", department: "platform", projectId });
    const child = store.createWorkItem({ title: "Child", parentId: root.id });
    const plain = store.createWorkItem({ title: "Plain", department: "platform" });
    const project = { ref: "platform:website", name: "Website" };
    expect(built(root.id).todo.project).toEqual(project);
    expect(built(child.id).todo.project).toEqual(project);
    expect(built(plain.id).todo.project).toBeNull();
    expect(template.renderTemplate("{{todo.project.name}} {{todo.project.ref}}", built(root.id))).toBe("Website platform:website");
    expect(template.renderTemplate("[{{todo.project.name}}]", built(plain.id))).toBe("[]");
  });

  it("carries it on a private board exactly as it carries the title", () => {
    db.prepare("INSERT INTO board_privacy (department, private, changed_by, changed_at) VALUES ('platform', 1, '@operator', '2026-01-01T00:00:00.000Z')").run();
    const secret = store.createWorkItem({ title: "Secret", department: "platform", projectId });
    expect(built(secret.id).todo).toMatchObject({ title: "Secret", project: { ref: "platform:website", name: "Website" } });
  });
});
