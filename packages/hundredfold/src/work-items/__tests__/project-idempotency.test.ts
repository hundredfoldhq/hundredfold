import { beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectStore } from "./project-fixtures.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-project-retry-"));

let s: ProjectStore;
let idempotent: typeof import("../create-idempotency.js");
let web: string;
let api: string;

beforeAll(async () => {
  s = await (await import("./project-fixtures.js")).loadProjectStore();
  idempotent = await import("../create-idempotency.js");
  web = s.project("platform", "Website").id;
  api = s.project("platform", "Api").id;
});

const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

describe("a create's retry key", () => {
  it("replays the same project, and conflicts on another, on none and on none named", () => {
    const input = { title: "once", department: "platform", projectId: web };
    const first = idempotent.createWorkItemIdempotent(input, "create-1");
    expect(idempotent.createWorkItemIdempotent(input, "create-1")).toMatchObject({ replayed: true, item: { id: first.item.id } });
    for (const other of [{ ...input, projectId: api }, { ...input, projectId: null }, { title: "once", department: "platform" }]) {
      expect(() => idempotent.createWorkItemIdempotent(other, "create-1")).toThrow(idempotent.WorkItemCreateIdempotencyConflictError);
    }
  });

  it("replays after the project has been archived", () => {
    const soon = s.project("platform", "Soon gone").id;
    const input = { title: "kept", department: "platform", projectId: soon };
    const first = idempotent.createWorkItemIdempotent(input, "create-2");
    s.projects.archiveProject(soon, { confirm: true });
    expect(idempotent.createWorkItemIdempotent(input, "create-2")).toMatchObject({ replayed: true, item: { id: first.item.id } });
  });

  it("replays a receipt written before projects, which named none", () => {
    const item = s.store.createWorkItem({ title: "before", department: "platform" });
    s.db.prepare("INSERT INTO work_item_create_receipts (key_digest, work_item_id, fingerprint, created_at) VALUES (?, ?, ?, 'now')")
      .run(createHash("sha256").update("create-old").digest("hex"), item.id, sha({ title: "before", department: "platform" }));
    expect(idempotent.createWorkItemIdempotent({ title: "before", department: "platform" }, "create-old"))
      .toMatchObject({ replayed: true, item: { id: item.id } });
  });
});

describe("an edit's retry key", () => {
  const edit = (id: string, projectId: string | null | undefined, version: number, idempotencyKey: string) =>
    s.store.updateWorkItemConditional(id, { title: "edited", ...(projectId === undefined ? {} : { projectId }) }, { expectedVersion: version, idempotencyKey })!;

  it("replays the same project, and conflicts on another, on none and on none named", () => {
    const item = s.store.createWorkItem({ title: "edit me", department: "platform" });
    expect(edit(item.id, web, item.version, "edit-1").replayed).toBe(false);
    expect(edit(item.id, web, item.version, "edit-1").replayed).toBe(true);
    for (const other of [api, null, undefined]) {
      expect(() => edit(item.id, other, item.version, "edit-1")).toThrow(s.store.WorkItemIdempotencyConflictError);
    }
    expect(s.row(item.id)).toBe(web);
  });

  it("replays a receipt written before projects", () => {
    const item = s.store.createWorkItem({ title: "old edit", department: "platform" });
    s.db.prepare("INSERT INTO work_item_edit_receipts (key_digest, request_fingerprint, result_version, created_at) VALUES (?, ?, 1, 'now')")
      .run(createHash("sha256").update("edit-old").digest("hex"), sha({ id: item.id, expectedVersion: 1, patch: { title: "edited" } }));
    expect(edit(item.id, undefined, 1, "edit-old").replayed).toBe(true);
  });
});
