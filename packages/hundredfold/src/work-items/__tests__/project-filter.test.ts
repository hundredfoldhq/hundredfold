import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectStore } from "./project-fixtures.js";
import type { ListWorkItemsFilter } from "../store.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-project-filter-"));

let s: ProjectStore;
const todo: Record<string, string> = {};

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
  const web = s.project("platform", "Website").id;
  const billing = s.project("platform", "Billing").id;
  const launch = s.project("growth", "Launch").id;
  const make = (name: string, input: Record<string, unknown>) => (todo[name] = s.store.createWorkItem({ title: name, ...input }).id);
  make("web", { department: "platform", projectId: web });
  make("webPart", { parentId: todo.web });
  make("billing", { department: "platform", projectId: billing });
  make("loose", { department: "platform" });
  make("loosePart", { parentId: todo.loose });
  make("launch", { department: "growth", projectId: launch });
  make("growthLoose", { department: "growth" });
  make("unfiled", {});
  // A sub-Todo in another department than its root is in its root's project.
  s.db.prepare("UPDATE work_items SET department = 'growth' WHERE id = ?").run(todo.webPart);
  // A row an older build left behind: the Todo has moved, so it is in no project.
  make("stale", { department: "platform", projectId: web });
  s.db.prepare("UPDATE work_items SET department = 'growth' WHERE id = ?").run(todo.stale);
});

/** The names of the Todos a filter lists, in the order they were made. */
function names(filter: ListWorkItemsFilter): string[] {
  const page = s.store.queryWorkItems(filter);
  const listed = new Set(page.workItems.map((item) => item.id));
  expect(page.total).toBe(listed.size);
  return Object.keys(todo).filter((name) => listed.has(todo[name]!));
}
const is = (...values: string[]): ListWorkItemsFilter => ({ match: [{ field: "project", values, not: false }] });
const not = (...values: string[]): ListWorkItemsFilter => ({ match: [{ field: "project", values, not: true }] });

describe("the project filter", () => {
  it("lists one project through the root", () => {
    expect(names(is("platform:website"))).toEqual(["web", "webPart"]);
    expect(names({ ...is("platform:website"), rootsOnly: true })).toEqual(["web"]);
  });

  it("lists several, across departments", () => {
    expect(names(is("platform:website", "growth:launch"))).toEqual(["web", "webPart", "launch"]);
    expect(names({ ...is("platform:billing", "growth:launch"), rootsOnly: true })).toEqual(["billing", "launch"]);
  });

  it("lists a department's Todos in no project with `-`, a stale row among them", () => {
    expect(names(is("platform:-"))).toEqual(["loose", "loosePart"]);
    expect(names(is("growth:-"))).toEqual(["growthLoose", "stale"]);
    expect(names(is("platform:-", "platform:billing"))).toEqual(["billing", "loose", "loosePart"]);
    expect(names({ ...is("platform:-"), rootsOnly: true })).toEqual(["loose"]);
  });

  it("matches nothing for a ref that does not resolve, and no department alone", () => {
    for (const value of ["platform:nope", "nowhere:-", "platform", "website"]) expect(names(is(value)), value).toEqual([]);
    expect(names(is("platform:nope", "platform:billing"))).toEqual(["billing"]);
  });

  it("leaves out with `is not`", () => {
    expect(names(not("platform:website"))).toEqual(["billing", "loose", "loosePart", "launch", "growthLoose", "unfiled", "stale"]);
    expect(names(not("platform:website", "platform:-", "growth:-", "growth:launch"))).toEqual(["billing", "unfiled"]);
    expect(names({ ...not("platform:website"), rootsOnly: true })).toEqual(["billing", "loose", "launch", "growthLoose", "unfiled", "stale"]);
    expect(names(not("platform:nope"))).toHaveLength(Object.keys(todo).length);
  });

  it("composes with the other filters, and applies to a text search", () => {
    expect(names({ ...is("platform:website"), rootDepartment: "platform" })).toEqual(["web", "webPart"]);
    expect(names({ ...is("platform:website"), department: "platform" })).toEqual(["web"]);
    expect(names({ ...is("platform:website"), text: "webPart" })).toEqual(["webPart"]);
    expect(names({ ...is("platform:billing"), text: "webPart" })).toEqual([]);
  });

  it("reads a ref that an older build's department now has as that department, not the project", () => {
    for (const ref of ["platform:billing", "platform:-"]) {
      s.db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES (?, 'ZZP', 'now')").run(ref);
      expect(names(is(ref)), ref).toEqual([]);
      s.db.prepare("DELETE FROM departments WHERE slug = ?").run(ref);
    }
  });

  // SC-007. A ref is computed from two columns, so left to itself SQLite walks every membership for it: over 10,000
  // Todos a column of one department's projects and its Todos in none took 1.7 times the department's own.
  it("finds a project's Todos by the project, without walking every membership", async () => {
    const { projectFilterCondition } = await import("../project-filter.js");
    const { sql, values } = projectFilterCondition(["platform:website", "platform:billing", "platform:-"]);
    const plan = s.db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM work_items WHERE ${sql}`).all(...values) as Array<{ detail: string }>;
    const steps = plan.map((step) => step.detail).join("\n");
    expect(steps).toContain("idx_wi_projects_project");
    expect(steps).not.toMatch(/SCAN (m|r)\b/);
  });
});
