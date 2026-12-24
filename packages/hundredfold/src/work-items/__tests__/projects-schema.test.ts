import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { logger } from "../../shared/logger.js";
import { PROJECTS_TABLE_DDL, WORK_ITEM_PROJECTS_TABLE_DDL } from "../projects-schema.js";
import type { ProjectStore } from "./project-fixtures.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-projects-schema-"));
process.env.HUNDREDFOLD_HOME = tmp;

let s: ProjectStore;

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
});

const shape = (sql: string | undefined) =>
  (sql ?? "").replace(/\bIF\s+NOT\s+EXISTS\b/gi, "").replace(/\s+/g, " ").replace(/;\s*$/, "").trim().toLowerCase();

const storedSql = (db: import("better-sqlite3").Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

function freshDatabase(name: string): { file: string; db: import("better-sqlite3").Database } {
  const file = path.join(tmp, name);
  const db = new Database(file);
  s.migrate.migrateWorkItemsSchema(db, "absent");
  return { file, db };
}

describe("the project tables are additive", () => {
  it("are created on a fresh database at their frozen shape, and verify", () => {
    const { db } = freshDatabase("fresh.db");
    expect(shape(storedSql(db, "projects"))).toBe(shape(PROJECTS_TABLE_DDL));
    expect(shape(storedSql(db, "work_item_projects"))).toBe(shape(WORK_ITEM_PROJECTS_TABLE_DDL));
    expect(() => s.migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("are gained by a database that predates them, with no other table changed", () => {
    const { file, db } = freshDatabase("heal.db");
    db.exec("DROP TABLE work_item_projects");
    db.exec("DROP TABLE projects");
    const before = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    db.close();

    expect(s.migrate.preflightWorkItemsDatabase(file)).toBe("current");
    const healed = new Database(file);
    expect(s.migrate.migrateWorkItemsSchema(healed, "current").rebuilt).toBe(false);
    const after = healed.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT IN ('projects', 'work_item_projects') ORDER BY name").all();
    expect(after).toEqual(before);
    expect(() => s.migrate.verifyCurrentWorkItemSchema(healed)).not.toThrow();
    healed.close();
  });

  it("refuses at preflight a table present at another shape", () => {
    const { file, db } = freshDatabase("drift.db");
    db.exec("DROP TABLE work_item_projects");
    db.exec("CREATE TABLE work_item_projects (work_item_id TEXT PRIMARY KEY)");
    db.close();
    expect(() => s.migrate.preflightWorkItemsDatabase(file)).toThrow(s.migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
  });

  it("checks a project's id, slug, name and description", () => {
    const { db } = freshDatabase("checks.db");
    db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES ('platform', 'PLA', 'now')").run();
    const insert = db.prepare(
      "INSERT INTO projects (id, department, slug, name, name_key, description, created_by, created_at, updated_at) VALUES (?, 'platform', ?, ?, ?, ?, '@operator', 'now', 'now')",
    );
    expect(() => insert.run("prj_000000000001", "web", "Web", "web", null)).not.toThrow();
    for (const [id, slug, name, description] of [
      ["spr_000000000002", "a", "A", null],
      ["prj_000000000003", "-a", "B", null],
      ["prj_000000000004", "a:b", "C", null],
      ["prj_000000000005", "a".repeat(41), "D", null],
      ["prj_000000000006", "e", "", null],
      ["prj_000000000007", "f", "f".repeat(81), null],
      ["prj_000000000008", "g", "G", "g".repeat(2001)],
    ] as const) {
      expect(() => insert.run(id, slug, name, String(name).toLowerCase() || "x", description)).toThrow(/CHECK/);
    }
    db.close();
  });
});

/** A build from before projects moves and re-parents Todos without knowing of the memberships. */
describe("boot repairs what an older build changed", () => {
  it("drops the rows that no longer fit, keeps the rest, and logs the count", () => {
    const home = s.store.createWorkItem({ title: "stays", department: "platform" });
    const moved = s.store.createWorkItem({ title: "moved by an older build", department: "platform" });
    const nested = s.store.createWorkItem({ title: "made a sub-Todo by an older build", department: "platform" });
    const unfiled = s.store.createWorkItem({ title: "unfiled by an older build", department: "platform" });
    const project = s.project("platform", "Website");
    for (const todo of [home, moved, nested, unfiled]) s.membership.setWorkItemProject(todo.id, project.id, "operator");

    s.db.prepare("UPDATE work_items SET department = 'growth' WHERE id = ?").run(moved.id);
    s.db.prepare("UPDATE work_items SET department = NULL WHERE id = ?").run(unfiled.id);
    s.db.prepare("UPDATE work_items SET parent_id = ?, root_id = ?, depth = 1 WHERE id = ?").run(home.id, home.id, nested.id);
    // Reads never show a row that does not fit, even before the next boot.
    expect(s.membership.projectIdOfTodo(s.db, moved.id)).toBeNull();

    const warn = vi.spyOn(logger, "warn");
    expect(() => s.migrate.verifyCurrentWorkItemSchema(s.db)).not.toThrow();
    s.migrate.migrateWorkItemsSchema(s.db);
    expect(s.db.prepare("SELECT work_item_id FROM work_item_projects").pluck().all()).toEqual([home.id]);
    expect(warn.mock.calls.map(([line]) => line)).toContainEqual(expect.stringContaining("dropped 3 project membership"));

    warn.mockClear();
    s.migrate.migrateWorkItemsSchema(s.db);
    expect(warn.mock.calls.map(([line]) => line)).not.toContainEqual(expect.stringContaining("project membership"));
    warn.mockRestore();
  });

  it("refuses only what cannot be repaired: a membership with no such project, or no such Todo", () => {
    const todo = s.store.createWorkItem({ title: "orphaned", department: "platform" });
    const project = s.project("platform", "Orphans");
    const insert = s.db.prepare("INSERT INTO work_item_projects (work_item_id, project_id, added_at) VALUES (?, ?, 'now')");
    s.db.pragma("foreign_keys = OFF");
    for (const [workItemId, projectId] of [[todo.id, "prj_00000000dead"], ["PLA-999999", project.id]]) {
      insert.run(workItemId, projectId);
      expect(() => s.migrate.verifyCurrentWorkItemSchema(s.db)).toThrow(s.migrate.UNSUPPORTED_PRERELEASE_TODO_DATA);
      s.db.prepare("DELETE FROM work_item_projects WHERE work_item_id = ?").run(workItemId);
    }
    s.db.pragma("foreign_keys = ON");
    expect(() => s.migrate.verifyCurrentWorkItemSchema(s.db)).not.toThrow();
  });

  it("logs a department an older build made with the name of a project's ref", () => {
    s.store.createWorkItem({ title: "seed", department: "growth" });
    s.project("growth", "Launch");
    s.db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES ('growth:launch', 'ZZQ', 'now')").run();
    const warn = vi.spyOn(logger, "warn");
    s.migrate.migrateWorkItemsSchema(s.db);
    expect(warn.mock.calls.map(([line]) => line)).toContainEqual(expect.stringContaining("growth:launch"));
    warn.mockRestore();
  });
});
