import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectStore } from "./project-fixtures.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-projects-"));

let s: ProjectStore;

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
});

/** The `code` of the ProjectError a call throws. */
function code(call: () => unknown): string | undefined {
  try {
    call();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe("creating a project", () => {
  it("gives it an id, a slug and a ref, and registers its department", () => {
    const project = s.projects.createProject({ department: "platform", name: "  Website  ", description: " The site. ", createdBy: "user:usr_1" });
    expect(project.id).toMatch(/^prj_[0-9a-f]{12}$/);
    expect(project).toMatchObject({
      department: "platform", slug: "website", ref: "platform:website", name: "Website", description: "The site.",
      createdBy: "user:usr_1", archived: false, archivedAt: null,
    });
    expect(s.db.prepare("SELECT 1 FROM departments WHERE slug = 'platform'").get()).toBeDefined();
  });

  it("makes the slug from the name", () => {
    expect(s.project("platform", "!Urgent").slug).toBe("urgent");
    expect(s.project("platform", "Ops & Q3 -- planning").slug).toBe("ops-q3-planning");
    expect(s.project("platform", "???").slug).toBe("project");
    expect(s.project("platform", "***").slug).toBe("project-2");
  });

  it("cuts a long slug so that a suffix still fits, and suffixes a clash", () => {
    const stem = "abcdefghij".repeat(4).slice(0, 39);
    const first = s.project("platform", `${stem}x`);
    const second = s.project("platform", `${stem}y`);
    const third = s.project("platform", `${stem}z`);
    expect(first.slug).toBe(stem.slice(0, 34));
    expect([second.slug, third.slug]).toEqual([`${stem.slice(0, 34)}-2`, `${stem.slice(0, 34)}-3`]);
    for (const project of [first, second, third]) expect(project.slug.length).toBeLessThanOrEqual(40);
  });

  it("trims a hyphen the cut leaves at the end", () => {
    expect(s.project("platform", `${"a".repeat(33)} tail`).slug).toBe("a".repeat(33));
  });

  it("steps past a slug whose ref is an existing department's name", () => {
    s.db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES ('platform:billing', 'ZZB', 'now')").run();
    expect(s.project("platform", "Billing").slug).toBe("billing-2");
  });

  it("refuses a name already taken in the department, ignoring case beyond ASCII and compatibility forms", () => {
    s.project("platform", "Été");
    expect(code(() => s.project("platform", "été"))).toBe("project_name_taken");
    expect(code(() => s.project("platform", "  ÉTÉ "))).toBe("project_name_taken");
    s.project("platform", "Office");
    expect(code(() => s.project("platform", "Oﬃce"))).toBe("project_name_taken");
    expect(s.project("growth", "été").department).toBe("growth");
  });

  it("refuses a missing or too long name, and a too long description", () => {
    expect(code(() => s.project("platform", "   "))).toBe("project_invalid_name");
    expect(code(() => s.project("platform", "n".repeat(81)))).toBe("project_invalid_name");
    // SQLite's length() stops at a NUL, so one would reach the column's own check.
    for (const name of ["\0abc", "a\0bc", "two\nlines"]) expect(code(() => s.project("platform", name))).toBe("project_invalid_name");
    expect(s.project("growth", "🚀".repeat(80)).name).toHaveLength(160);
    expect(code(() => s.projects.createProject({ department: "platform", name: "Long", description: "d".repeat(2001), createdBy: "@operator" })))
      .toBe("project_invalid_description");
  });

  it("refuses an archived department, and a department name with a colon", () => {
    s.project("retired", "Before");
    s.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('retired', 'now')").run();
    expect(code(() => s.project("retired", "After"))).toBe("department-archived");
    expect(() => s.project("made:up", "No")).toThrow(/colon/);
    expect(s.db.prepare("SELECT 1 FROM departments WHERE slug = 'made:up'").get()).toBeUndefined();
  });
});

describe("renaming and describing", () => {
  it("keeps the slug, and frees the old name", () => {
    const project = s.project("design", "First name");
    const renamed = s.projects.updateProject(project.id, { name: "Second name", description: "why" });
    expect(renamed).toMatchObject({ slug: "first-name", ref: "design:first-name", name: "Second name", description: "why" });
    expect(s.projects.updateProject(project.id, { description: null })).toMatchObject({ name: "Second name", description: null });
    expect(s.project("design", "First name").slug).toBe("first-name-2");
  });

  it("allows a change of case only, refuses another project's name, and writes nothing for no change", () => {
    const one = s.project("design", "Alpha");
    s.project("design", "Beta");
    expect(s.projects.updateProject(one.id, { name: "ALPHA" }).name).toBe("ALPHA");
    expect(code(() => s.projects.updateProject(one.id, { name: "beta" }))).toBe("project_name_taken");
    const before = s.projects.getProject(one.id)!.updatedAt;
    s.db.prepare("UPDATE projects SET updated_at = 'then' WHERE id = ?").run(one.id);
    expect(s.projects.updateProject(one.id, { name: "ALPHA" }).updatedAt).toBe("then");
    expect(before).not.toBe("then");
    expect(code(() => s.projects.updateProject("prj_000000000000", { name: "x" }))).toBe("project_not_found");
  });
});

describe("archiving, and the list with its counts", () => {
  it("counts a project's Todos with their sub-Todos, and asks before archiving open ones", () => {
    const project = s.project("counts", "Website");
    const other = s.project("counts", "Api");
    const open = s.store.createWorkItem({ title: "open", department: "counts", projectId: project.id });
    s.store.createWorkItem({ title: "part", parentId: open.id });
    const done = s.store.createWorkItem({ title: "done", department: "counts", projectId: project.id });
    s.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(done.id);
    s.store.createWorkItem({ title: "loose", department: "counts" });
    // A row an older build left behind counts nowhere.
    const stale = s.store.createWorkItem({ title: "stale", department: "counts", projectId: project.id });
    s.db.prepare("UPDATE work_items SET department = 'elsewhere' WHERE id = ?").run(stale.id);

    expect(s.projects.listProjects({ department: "counts" }).map((p) => [p.name, p.openTodos, p.todos]))
      .toEqual([["Api", 0, 0], ["Website", 2, 3]]);

    let refused: { code?: string; openTodos?: number } = {};
    try {
      s.projects.archiveProject(project.id);
    } catch (error) {
      refused = error as typeof refused;
    }
    expect(refused).toMatchObject({ code: "project_has_open_todos", openTodos: 2 });
    expect(s.projects.getProject(project.id)!.archived).toBe(false);

    const archived = s.projects.archiveProject(project.id, { confirm: true });
    expect(archived).toMatchObject({ archived: true, archivedAt: expect.any(String) });
    expect(s.projects.archiveProject(project.id).archivedAt).toBe(archived.archivedAt);
    expect(s.projects.archiveProject(other.id).archived).toBe(true);
    // Nothing else changes: the Todos are still in it, and it keeps its name and slug.
    expect(s.membership.projectOfTodo(open.id)).toMatchObject({ id: project.id, archived: true });
    expect(code(() => s.project("counts", "Website"))).toBe("project_name_taken");

    expect(s.projects.listProjects({ department: "counts" })).toEqual([]);
    expect(s.projects.listProjects({ department: "counts", includeArchived: true })).toHaveLength(2);
    expect(s.projects.unarchiveProject(project.id)).toMatchObject({ archived: false, archivedAt: null });
    expect(s.projects.listProjects({ department: "counts" }).map((p) => p.name)).toEqual(["Website"]);
  });

  it("lists by department then name, leaving out the projects of an archived department", () => {
    s.project("sorted", "beta");
    s.project("sorted", "Alpha");
    s.project("sorted", "gamma");
    const listed = s.projects.listProjects();
    expect(listed.filter((p) => p.department === "sorted").map((p) => p.name)).toEqual(["Alpha", "beta", "gamma"]);
    const departments = listed.map((p) => p.department);
    expect(departments).toEqual([...departments].sort());
    expect(departments).not.toContain("retired");
    expect(s.projects.listProjects({ includeArchived: true }).some((p) => p.department === "retired")).toBe(true);
  });
});
