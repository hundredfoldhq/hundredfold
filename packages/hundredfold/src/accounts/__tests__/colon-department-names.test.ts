import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startBoardHarness, type BoardHarness } from "./board-harness.js";

/**
 * specs/018-todo-projects/contracts/http.md, the table of names with a colon: no new department has one, and
 * registering one never stops a listing. These are the rows answered above the store; the rest are with the ref
 * reader's tests (work-items/__tests__/project-ref.test.ts).
 */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-colon-names-"));
process.env.HUNDREDFOLD_HOME = home;

let h: BoardHarness;
let store: typeof import("../../work-items/store.js");

const POSIX = process.platform !== "win32";

function writeEmployee(name: string, department: string): void {
  const dir = path.join(home, "org", "misc");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.yaml`), `name: ${name}\ndisplayName: ${name}\ndepartment: "${department}"\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n`);
}

beforeAll(async () => {
  writeEmployee("colon-agent", "new:team");
  // Windows allows no colon in a directory name, so no org file can name one there.
  if (POSIX) {
    fs.mkdirSync(path.join(home, "org", "new:files"), { recursive: true });
    fs.writeFileSync(path.join(home, "org", "new:files", "department.yaml"), "scope: scoped\n");
    fs.mkdirSync(path.join(home, "org", "plain"), { recursive: true });
    fs.writeFileSync(path.join(home, "org", "plain", "department.yaml"), "scope: scoped\n");
  }
  h = await startBoardHarness({ sessions: true });
  store = await import("../../work-items/store.js");
}, 60_000);
afterAll(async () => { await h.close(); });

const registered = (slug: string) => h.db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(slug) !== undefined;

describe("a listing skips and logs a new name with a colon, and lists the rest", () => {
  it.runIf(POSIX)("one an org file names, in the departments list", async () => {
    const reply = await h.operator("GET", "/api/departments");
    expect(reply.status).toBe(200);
    const slugs = reply.body.departments.map((row: { slug: string }) => row.slug);
    expect(slugs).toEqual(expect.arrayContaining(["ops", "design", "plain"]));
    expect(slugs).not.toContain("new:files");
    expect(registered("new:files")).toBe(false);
  });

  it.runIf(POSIX)("one the operator asks to archive, which would register it", async () => {
    const reply = await h.operator("POST", `/api/departments/${encodeURIComponent("new:files")}/archive`, { confirm: true });
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(reply.status).toBeLessThan(500);
    expect(registered("new:files")).toBe(false);
  });

  it("one a board role names, in a member's boards", async () => {
    const member = await h.join("member@example.test", "collaborator");
    const { upsertGrant } = await import("../board-members.js");
    upsertGrant(h.db, { userId: member.userId, department: "new:board", role: "collaborator", grantedBy: "@operator" });
    const reply = await h.as(member, "GET", "/api/member/boards");
    expect(reply.status).toBe(200);
    expect(reply.body.boards.map((board: { department: string }) => board.department)).toEqual(["ops"]);
    expect(registered("new:board")).toBe(false);
  });
});

describe("work delegated to an agent of one, with a new Todo", () => {
  it("is made in no department", async () => {
    const reply = await h.operator("POST", "/api/delegations", { employee: "colon-agent", task: "Do the thing" });
    expect(reply.status, reply.text).toBeLessThan(300);
    const item = store.getWorkItem(reply.body.workItemId)!;
    expect(item).toMatchObject({ assignee: "colon-agent", department: null });
    expect(registered("new:team")).toBe(false);
  });
});

describe("a custom app that names one for a new Todo", () => {
  it("is refused as a department that is not found, and nothing is made", async () => {
    const { todoVerbs } = await import("../../apps/host/todos.js");
    const app = todoVerbs({ id: "demo-app" });
    const root = app.create({ title: "welcome", department: "ops" });
    const before = store.listWorkItems().length;
    expect(() => app.create({ title: "planted", department: "ops:website" })).toThrow(/department ops:website not found/);
    expect(() => app.create({ title: "planted", department: "ops:-", parentId: root.id })).toThrow(/department ops:- not found/);
    expect(store.listWorkItems().length).toBe(before);
    expect(registered("ops:website")).toBe(false);
  });

  it("may still name one that is already registered", async () => {
    const { todoVerbs } = await import("../../apps/host/todos.js");
    h.db.prepare("INSERT INTO departments (slug, prefix, created_at) VALUES ('old:name', 'OLD', 'now')").run();
    expect(todoVerbs({ id: "demo-app" }).create({ title: "kept", department: "old:name" }).department).toBe("old:name");
  });
});
