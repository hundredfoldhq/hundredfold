import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  V1_WORK_ITEMS_TABLE_DDL,
  V1_WORK_ITEM_IDENTITY_TABLES_DDL,
} from "../frozen-schemas.js";
import type { ProjectStore } from "./project-fixtures.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-project-ref-"));
process.env.HUNDREDFOLD_HOME = tmp;

let s: ProjectStore;
let ref: typeof import("../project-ref.js");
let departments: typeof import("../departments.js");
let websiteId: string;
let archivedId: string;

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
  ref = await import("../project-ref.js");
  departments = await import("../departments.js");
  websiteId = s.project("platform", "Website").id;
  archivedId = s.project("platform", "Legacy").id;
  s.projects.archiveProject(archivedId);
  // Somebody once typed this on an open instance.
  s.db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES ('old:name', 'OLD', 'now')").run();
});

const registered = (slug: string) => s.db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(slug) !== undefined;
const todoCount = () => s.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get() as number;

describe("reading a ref", () => {
  it("reads an existing department, a colon in its name included, as that department", () => {
    expect(ref.readProjectRef(s.db, "platform")).toEqual({ department: "platform", project: "unnamed" });
    expect(ref.readProjectRef(s.db, "old:name")).toEqual({ department: "old:name", project: "unnamed" });
  });

  it("reads text with no colon as a department's name, registered or not, and makes nothing", () => {
    expect(ref.readProjectRef(s.db, "platfrom")).toEqual({ department: "platfrom", project: "unnamed" });
    expect(registered("platfrom")).toBe(false);
  });

  it("reads a project, `-` for no project, and an archived project", () => {
    expect(ref.readProjectRef(s.db, "platform:website")).toMatchObject({ department: "platform", project: { id: websiteId, archived: false } });
    expect(ref.readProjectRef(s.db, "platform:-")).toEqual({ department: "platform", project: "none" });
    expect(ref.readProjectRef(s.db, "platform:legacy")).toMatchObject({ project: { id: archivedId, archived: true } });
  });

  it("splits at the last colon, so a department registered with one can have projects", () => {
    const inside = s.project("old:name", "Inside");
    expect(inside.ref).toBe("old:name:inside");
    expect(ref.readProjectRef(s.db, "old:name:inside")).toMatchObject({ department: "old:name", project: { id: inside.id } });
    expect(ref.readProjectRef(s.db, "old:name:-")).toEqual({ department: "old:name", project: "none" });
  });

  it("resolves nothing for an unknown project or department", () => {
    for (const text of ["platform:nope", "platfrom:website", "platfrom:-", "platform:", ":website", "platform:Website", "old:nope"]) {
      expect(ref.readProjectRef(s.db, text), text).toBeUndefined();
    }
  });

  it("gives what a write names: nothing, none, or the project", () => {
    expect(ref.namedProjectId(ref.readProjectRef(s.db, "platform")!)).toBeUndefined();
    expect(ref.namedProjectId(ref.readProjectRef(s.db, "platform:-")!)).toBeNull();
    expect(ref.namedProjectId(ref.readProjectRef(s.db, "platform:website")!)).toBe(websiteId);
  });
});

/** contracts/http.md's table of names with a colon: the rows the store answers. */
describe("no new department has a colon in its name", () => {
  it("is refused by the store on every write, so a caller that skips the routes cannot make one", async () => {
    const { TodoDepartmentNotAllowedError } = await import("../../shared/todo-departments-config.js");
    const root = s.store.createWorkItem({ title: "root", department: "platform" });
    const before = todoCount();
    const burns = s.db.prepare("SELECT COUNT(*) FROM work_item_id_burns").pluck().get();
    for (const write of [
      () => s.store.createWorkItem({ title: "new", department: "platform:nope" }),
      () => s.store.createWorkItem({ title: "under", parentId: root.id, department: "platform:nope" }),
      () => s.store.updateWorkItemConditional(root.id, { department: "platform:nope" }, { expectedVersion: root.version }),
      () => s.store.updateWorkItem(root.id, { department: "platform:nope" }),
      () => s.store.ensureDepartmentRegistered("platform:nope"),
    ]) {
      expect(write).toThrow(TodoDepartmentNotAllowedError);
    }
    expect(registered("platform:nope")).toBe(false);
    expect(todoCount()).toBe(before);
    expect(s.db.prepare("SELECT COUNT(*) FROM work_item_id_burns").pluck().get()).toBe(burns);
    expect(s.store.getWorkItem(root.id)).toMatchObject({ department: "platform", version: root.version });
  });

  it("keeps a department already registered with one working", () => {
    const made = s.store.createWorkItem({ title: "in the old one", department: "old:name" });
    expect(made.id.startsWith("OLD-")).toBe(true);
    expect(s.store.createWorkItem({ title: "part", parentId: made.id }).department).toBe("old:name");
    const moved = s.store.createWorkItem({ title: "moving in", department: "platform" });
    expect(s.store.updateWorkItem(moved.id, { department: "old:name" })!.department).toBe("old:name");
  });

  it("registers at boot the departments Todos are already in", () => {
    const item = s.store.createWorkItem({ title: "legacy" });
    s.db.prepare("UPDATE work_items SET department = 'typed:once' WHERE id = ?").run(item.id);
    s.migrate.migrateWorkItemsSchema(s.db);
    expect(registered("typed:once")).toBe(true);
    expect(departments.reconcileDepartmentRegistry(s.db)).toBe(0);
  });

  it("boots a version 1 database whose Todos are in one", () => {
    const file = path.join(tmp, "v1.db");
    const db = new Database(file);
    db.exec(V1_WORK_ITEMS_TABLE_DDL);
    db.exec(V1_WORK_ITEM_IDENTITY_TABLES_DDL);
    db.exec(s.migrate.WORK_ITEM_EVENTS_DDL);
    db.exec(s.migrate.WORK_ITEM_EDIT_RECEIPTS_DDL);
    db.exec(s.migrate.V1_WORK_ITEM_IDENTITY_TRIGGERS_DDL);
    s.migrate.registerWorkItemIdentityFunctions(db);
    const now = "2026-07-01T00:00:00.000Z";
    const claim = s.migrate.allocateWorkItemIdV1ForTest(db, now, "Acme Corp");
    s.migrate.useWorkItemAllocationClaim(db, claim, () => {
      db.prepare(
        `INSERT INTO work_items (id, title, status, department, priority, version, source, rounds, created_at, updated_at)
         VALUES (?, 'seed', 'backlog', 'a:b', 2, 1, 'human', 0, ?, ?)`,
      ).run(claim.id, now, now);
    });
    expect(s.migrate.migrateWorkItemsSchema(db, "v1").rebuilt).toBe(true);
    expect(db.prepare("SELECT slug FROM departments").pluck().all()).toEqual(["a:b"]);
    expect(() => s.migrate.verifyCurrentWorkItemSchema(db)).not.toThrow();
    db.close();
  });

  it("leaves a Todo where it is when assigned to an agent of one", () => {
    const item = s.store.createWorkItem({ title: "assigned", department: "platform" });
    const assigned = s.transitions.assignWorkItem(item.id, "mover", "new:dept", "operator")!;
    expect(assigned).toMatchObject({ assignee: "mover", department: "platform" });
    const loose = s.store.createWorkItem({ title: "unfiled" });
    expect(s.transitions.assignWorkItem(loose.id, "mover", "new:dept", "operator")!.department).toBeNull();
    expect(registered("new:dept")).toBe(false);
    // One that exists is followed, as any department is.
    expect(s.transitions.assignWorkItem(item.id, "other", "old:name", "operator")!.department).toBe("old:name");
  });

  it("does not take a configured default that would be a new one", async () => {
    const { usableDefaultDepartment } = await import("../department-archive.js");
    expect(usableDefaultDepartment(s.db, "new:default")).toBeNull();
    expect(usableDefaultDepartment(s.db, "old:name")).toBe("old:name");
  });
});
