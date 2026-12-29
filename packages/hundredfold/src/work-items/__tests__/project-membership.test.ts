import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brokenMemberships, type ProjectStore } from "./project-fixtures.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-project-rule-"));

let s: ProjectStore;
let web: string;
let api: string;
let launch: string;
let old: string;

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
  web = s.project("platform", "Website").id;
  api = s.project("platform", "Api").id;
  launch = s.project("growth", "Launch").id;
  old = s.project("platform", "Old").id;
  s.projects.archiveProject(old);
});

const root = (projectId?: string | null, department = "platform") =>
  s.store.createWorkItem({ title: "root", department, ...(projectId === undefined ? {} : { projectId }) });
const under = (parentId: string) => s.store.createWorkItem({ title: "sub", parentId });
const read = (id: string) => s.store.getWorkItem(id)!;
const shown = (id: string) => s.membership.projectIdOfTodo(s.db, id);
const edit = (id: string, input: Parameters<ProjectStore["store"]["updateWorkItemConditional"]>[1]) =>
  s.store.updateWorkItemConditional(id, input, { expectedVersion: read(id).version, actor: "operator" })!.item;
const refusal = (call: () => unknown): { code?: string; message?: string } => {
  try {
    call();
  } catch (error) {
    return error as { code?: string; message: string };
  }
  return {};
};
const todoCount = () => s.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get() as number;
const eventCount = () => s.db.prepare("SELECT COUNT(*) FROM work_item_events").pluck().get() as number;

/* One block per row of the table in specs/018-todo-projects/data-model.md, "The rule". */

describe("creating a root", () => {
  it("files it in the named project and records who did", () => {
    const item = s.store.createWorkItem({ title: "filed", department: "platform", projectId: web, createdBy: "a-lead" });
    expect(s.row(item.id)).toBe(web);
    expect(s.changes(item.id)).toEqual([{ project: web, from: null }]);
    expect(s.store.listWorkItemEvents(item.id).find((e) => e.kind === "project_changed")!.actor).toBe("a-lead");
  });

  it("records nothing when no project is named, or none is", () => {
    for (const item of [root(), root(null)]) {
      expect(s.row(item.id)).toBeUndefined();
      expect(s.changes(item.id)).toEqual([]);
    }
  });

  it("refuses a project of another department, of no department, an unknown one and an archived one, and burns no number", () => {
    const before = todoCount();
    const burns = s.db.prepare("SELECT COUNT(*) FROM work_item_id_burns").pluck().get();
    expect(refusal(() => root(launch)).code).toBe("project_unknown");
    expect(refusal(() => s.store.createWorkItem({ title: "nowhere", projectId: web })).code).toBe("project_unknown");
    expect(refusal(() => root("prj_000000000000")).code).toBe("project_unknown");
    expect(refusal(() => root(old)).code).toBe("project_archived");
    expect(todoCount()).toBe(before);
    expect(s.db.prepare("SELECT COUNT(*) FROM work_item_id_burns").pluck().get()).toBe(burns);
  });
});

describe("creating a sub-Todo", () => {
  it("refuses a named project, naming the root", () => {
    const top = root(web);
    const before = todoCount();
    for (const projectId of [api, web, null]) {
      const refused = refusal(() => s.store.createWorkItem({ title: "sub", parentId: top.id, projectId }));
      expect(refused.code).toBe("project_on_subtask");
      expect(refused.message).toContain(top.id);
    }
    expect(todoCount()).toBe(before);
  });

  it("is in its root's project and holds no row", () => {
    const child = under(root(web).id);
    expect(s.row(child.id)).toBeUndefined();
    expect(shown(child.id)).toBe(web);
    expect(s.changes(child.id)).toEqual([]);
  });
});

describe("editing the department", () => {
  it("takes the Todo out of its project, in the same write", () => {
    const item = root(web);
    const moved = edit(item.id, { department: "growth" });
    expect(s.row(item.id)).toBeUndefined();
    expect(s.changes(item.id).at(-1)).toEqual({ project: null, from: web, reason: "department_moved" });
    expect(moved.version).toBe(item.version + 1);
    // Nothing comes back when it returns.
    edit(item.id, { department: "platform" });
    expect(shown(item.id)).toBeNull();
    expect(s.changes(item.id)).toHaveLength(2);
  });

  it("puts it in the named project of the new department", () => {
    const item = root(web);
    edit(item.id, { department: "growth", projectId: launch });
    expect(s.row(item.id)).toBe(launch);
    expect(s.changes(item.id).at(-1)).toEqual({ project: launch, from: web, reason: "department_moved" });
  });

  it("refuses a project that is not the new department's, and writes nothing", () => {
    const item = root(web);
    const before = eventCount();
    expect(refusal(() => edit(item.id, { department: "growth", projectId: api })).code).toBe("project_unknown");
    expect(refusal(() => edit(item.id, { department: "growth", projectId: web })).code).toBe("project_unknown");
    expect(read(item.id)).toMatchObject({ department: "platform", version: item.version });
    expect(s.row(item.id)).toBe(web);
    expect(eventCount()).toBe(before);
  });

  it("records nothing for a Todo in no project, or for the department it is already in", () => {
    const loose = root();
    edit(loose.id, { department: "growth" });
    expect(s.changes(loose.id)).toEqual([]);
    const filed = root(web);
    edit(filed.id, { department: "platform", title: "renamed" });
    expect(s.row(filed.id)).toBe(web);
    expect(s.changes(filed.id)).toHaveLength(1);
  });

  it("is settled by the internal update path too", () => {
    const item = root(web);
    s.store.updateWorkItem(item.id, { department: "growth" }, "operator");
    expect(s.row(item.id)).toBeUndefined();
    expect(s.changes(item.id).at(-1)).toEqual({ project: null, from: web, reason: "department_moved" });
    s.store.updateWorkItem(item.id, { projectId: launch }, "operator");
    expect(s.row(item.id)).toBe(launch);
  });

  it("clearing the department leaves the project", () => {
    const item = root(web);
    edit(item.id, { department: null });
    expect(s.row(item.id)).toBeUndefined();
  });
});

describe("a department move takes the sub-Todos, and only the root's project is settled", () => {
  it("in a confined department, whose sub-Todos move by the guard's own write", async () => {
    const { setDepartmentScopeResolver } = await import("../department-scope.js");
    setDepartmentScopeResolver((department) => (department === "sealed" ? "scoped" : "open"));
    try {
      const vault = s.project("sealed", "Vault").id;
      const item = root(vault, "sealed");
      const child = under(item.id);
      expect(shown(child.id)).toBe(vault);
      edit(item.id, { department: "growth", projectId: launch });
      expect(read(child.id).department).toBe("growth");
      expect([s.row(item.id), s.row(child.id), shown(child.id)]).toEqual([launch, undefined, launch]);
      expect(s.changes(child.id)).toEqual([]);
      expect(brokenMemberships(s.db)).toEqual([]);
    } finally {
      setDepartmentScopeResolver(null);
    }
  });
});

describe("assigning a root", () => {
  it("leaves one in a project where it is, so the project stays", () => {
    const item = root(web);
    const assigned = s.transitions.assignWorkItem(item.id, "grower", "growth", "operator")!;
    expect(assigned).toMatchObject({ assignee: "grower", department: "platform" });
    expect(s.row(item.id)).toBe(web);
    expect(s.changes(item.id)).toHaveLength(1);
  });

  it("moves one in no project to its assignee's department, as before", () => {
    const item = root();
    expect(s.transitions.assignWorkItem(item.id, "grower", "growth", "operator")!.department).toBe("growth");
  });
});

describe("assigning a Todo an older build moved", () => {
  it("does not bring its old project back when it lands in that department again", () => {
    const item = root(web);
    // The older build moves it and leaves the row, which no read shows.
    s.db.prepare("UPDATE work_items SET department = 'growth' WHERE id = ?").run(item.id);
    expect(s.transitions.assignWorkItem(item.id, "platformer", "platform", "operator")!.department).toBe("platform");
    expect([s.row(item.id), shown(item.id)]).toEqual([undefined, null]);
  });
});

describe("assigning a sub-Todo", () => {
  it("may change its own department, and its project is still its root's", () => {
    const top = root(web);
    const child = under(top.id);
    const assigned = s.transitions.assignWorkItem(child.id, "grower", "growth", "operator")!;
    expect(assigned.department).toBe("growth");
    expect([shown(child.id), s.row(child.id)]).toEqual([web, undefined]);
    expect(s.changes(child.id)).toEqual([]);
  });
});

describe("making a sub-Todo", () => {
  it("drops the Todo's own row, and says which project it now reads", () => {
    const parent = root(api);
    const item = root(web);
    s.reparent.reparentWorkItem(item.id, parent.id, { actor: "operator" });
    expect(s.row(item.id)).toBeUndefined();
    expect(shown(item.id)).toBe(api);
    expect(s.changes(item.id).at(-1)).toEqual({ project: api, from: web, reason: "reparented" });
  });

  it("says nothing when the project does not change", () => {
    const parent = root(web);
    const item = root(web);
    s.reparent.reparentWorkItem(item.id, parent.id, { actor: "operator" });
    expect(s.row(item.id)).toBeUndefined();
    expect(s.changes(item.id)).toHaveLength(1);
  });
});

describe("detaching to a root", () => {
  it("keeps the old root's project when the departments match", () => {
    const child = under(root(web).id);
    s.reparent.reparentWorkItem(child.id, null, { actor: "operator" });
    expect(s.row(child.id)).toBe(web);
    expect(s.changes(child.id)).toEqual([]);
  });

  it("keeps an archived one too", () => {
    const hold = s.project("platform", "Held").id;
    const child = under(root(hold).id);
    s.projects.archiveProject(hold, { confirm: true });
    s.reparent.reparentWorkItem(child.id, null, { actor: "operator" });
    expect(s.row(child.id)).toBe(hold);
  });

  it("leaves it in none when its own department differs, and says so", () => {
    const top = root(web);
    const child = under(top.id);
    s.transitions.assignWorkItem(child.id, "grower", "growth", "operator");
    s.reparent.reparentWorkItem(child.id, null, { actor: "operator" });
    expect(shown(child.id)).toBeNull();
    expect(s.row(child.id)).toBeUndefined();
    expect(s.changes(child.id)).toEqual([{ project: null, from: web, reason: "reparented" }]);
  });
});

describe("re-parenting under another root", () => {
  it("writes no row: it reads its new root's, and its history says so", () => {
    const child = under(root(web).id);
    s.reparent.reparentWorkItem(child.id, root(api).id, { actor: "operator" });
    expect(s.row(child.id)).toBeUndefined();
    expect(shown(child.id)).toBe(api);
    expect(s.changes(child.id)).toEqual([{ project: api, from: web, reason: "reparented" }]);
  });
});

describe("setting the project", () => {
  const set = (id: string, projectId: string | null) => s.membership.setWorkItemProject(id, projectId, "operator");

  it("moves it within the department, bumps the version and records the change", () => {
    const item = root();
    expect(set(item.id, web)).toEqual({ changed: true, project: { id: web, ref: "platform:website", name: "Website", archived: false } });
    expect(read(item.id).version).toBe(item.version + 1);
    set(item.id, api);
    expect(set(item.id, null)).toEqual({ changed: true, project: null });
    expect(s.changes(item.id)).toEqual([{ project: web, from: null }, { project: api, from: web }, { project: null, from: api }]);
  });

  it("changes and records nothing for the project it already has, archived or not", () => {
    const keep = s.project("platform", "Kept").id;
    const item = root(keep);
    s.projects.archiveProject(keep, { confirm: true });
    const before = [eventCount(), read(item.id).version];
    expect(set(item.id, keep).changed).toBe(false);
    expect(edit(item.id, { projectId: keep }).version).toBe(before[1]);
    expect(set(root().id, null).changed).toBe(false);
    expect(eventCount()).toBe(before[0]! + 1); // the second root's own `created`
    expect(read(item.id).version).toBe(before[1]);
  });

  it("refuses an archived project, another department's, a sub-Todo and an unknown Todo", () => {
    const item = root();
    expect(refusal(() => set(item.id, old)).code).toBe("project_archived");
    expect(refusal(() => set(item.id, launch)).code).toBe("project_unknown");
    const child = under(item.id);
    const refused = refusal(() => set(child.id, web));
    expect(refused.code).toBe("project_on_subtask");
    expect(refused.message).toContain(item.id);
    expect(refusal(() => edit(child.id, { projectId: null })).code).toBe("project_on_subtask");
    expect(refusal(() => set("PLA-999999", web)).code).toBe("todo_not_found");
  });

  it("refuses entry to a project whose department is archived", () => {
    const shut = s.project("closing", "Shut").id;
    const item = root(undefined, "closing");
    s.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('closing', 'now')").run();
    expect(refusal(() => set(item.id, shut)).code).toBe("department-archived");
  });

  it("is what an edit that names only a project does: one event, one version, no metadata edit", () => {
    const item = root(web);
    const edited = edit(item.id, { projectId: api });
    expect(edited.version).toBe(item.version + 1);
    expect(s.changes(item.id).at(-1)).toEqual({ project: api, from: web });
    expect(s.store.listWorkItemEvents(item.id).some((e) => e.kind === "metadata_edited")).toBe(false);
  });

  it("is no metadata edit beside the department the Todo is already in, and is one beside a date flag", () => {
    const metadata = (id: string) => s.store.listWorkItemEvents(id).filter((e) => e.kind === "metadata_edited").map((e) => e.detail?.updatedFields);
    const item = root(web);
    edit(item.id, { department: "platform", projectId: api });
    expect(s.row(item.id)).toBe(api);
    expect(metadata(item.id)).toEqual([]);
    const dated = s.store.createWorkItem({ title: "dated", department: "platform", dueAt: "2026-12-31T00:00:00.000Z" });
    // The same instant, now read as a whole day.
    edit(dated.id, { dueAt: dated.dueAt, dueDateOnly: true, projectId: web });
    expect(metadata(dated.id)).toHaveLength(1);
  });
});

describe("an occurrence of a repeating Todo", () => {
  const occurrence = (projectId: string | null, department = "platform") => {
    const item = root(undefined, department);
    s.membership.fileOccurrence({ id: item.id, projectId, actor: "calendar" });
    return item.id;
  };

  it("takes the series' project when it is open and in the board's department", () => {
    const id = occurrence(web);
    expect(s.row(id)).toBe(web);
    expect(s.changes(id)).toEqual([{ project: web, from: null }]);
  });

  it("takes none when it is archived, elsewhere or gone, and records why", () => {
    for (const projectId of [old, launch, "prj_000000000000"]) {
      const id = occurrence(projectId);
      expect(s.row(id)).toBeUndefined();
      expect(s.changes(id)).toEqual([{ project: null, from: projectId, reason: "series_project_unavailable" }]);
    }
  });

  it("does nothing for a series with no project", () => {
    expect(s.changes(occurrence(null))).toEqual([]);
  });

  it("made under a Todo it writes no row: it is a sub-Todo", () => {
    const child = under(root(web).id);
    s.membership.fileOccurrence({ id: child.id, projectId: api, actor: "calendar" });
    expect([s.row(child.id), shown(child.id), s.changes(child.id).length]).toEqual([undefined, web, 0]);
  });
});

describe("reading", () => {
  it("answers the root's project for one Todo and for a page, and nothing for a stale row", () => {
    const top = root(web);
    const child = under(top.id);
    const loose = root();
    const project = { id: web, ref: "platform:website", name: "Website", archived: false };
    expect(s.membership.projectOfTodo(child.id)).toEqual(project);
    expect([...s.membership.projectsOfTodos([top.id, child.id, loose.id])]).toEqual([[top.id, project], [child.id, project], [loose.id, null]]);
    expect(s.membership.projectsOfTodos([]).size).toBe(0);
    s.db.prepare("UPDATE work_items SET department = 'growth' WHERE id = ?").run(top.id);
    expect(s.membership.projectOfTodo(child.id)).toBeNull();
    s.db.prepare("UPDATE work_items SET department = 'platform' WHERE id = ?").run(top.id);
  });
});

describe("after all of the above", () => {
  it("no membership breaks the rule", () => {
    expect(brokenMemberships(s.db)).toEqual([]);
  });
});
