import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

/** specs/018-todo-projects, T011 and T014: a member's own agent files and lists by ref, on the boards its person holds. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-agent-projects-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

let h: BoardHarness;
let member: Member;
let headers: Record<string, string>;
let board: string;

beforeAll(async () => {
  const world = await import("./operator-world.js");
  const personal = await import("./personal-world.js");
  h = await world.startWorld();
  await world.seedWorld(h);
  member = await h.join("cleo@example.test", "collaborator", "ops", "Cleo");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  board = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, board, `user:${member.userId}`, "cleos-planner");
  await personal.reloadOrg(h);
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  await h.operator("POST", "/api/departments/ops/projects", { name: "Website" });
  await h.operator("POST", "/api/departments/design/projects", { name: "Launch" });
  expect((await h.as(member, "POST", `/api/member/boards/${board}/projects`, { name: "Tax" })).status).toBe(201);

  const person = `user:${member.userId}`;
  const standing = await import("../../sessions/held/standing.js");
  const { grant } = standing.holdDecision(h.db, person, "held-chat") as { grant: object };
  const id = (await import("../../sessions/registry.js")).createSession({
    engine: "claude", source: "web", sourceRef: "held:projects", sessionKey: "held:projects", employee: "cleos-planner", held: grant, people: [person],
  } as never).id;
  const identity = await import("../../mcp/identity.js");
  headers = {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
  };
}, 120_000);
afterAll(async () => { await h?.close(); });

const as = (method: string, url: string, body?: unknown) => h.request(method, url, { bearer: true, headers, ...(body === undefined ? {} : { body }) });

describe("a member's own agent", () => {
  let filed: string;

  it("files a Todo by ref on a board its person holds", async () => {
    const made = await as("POST", "/api/work-items", { title: "return", department: `${board}:tax` });
    expect(made.status, made.text).toBe(201);
    expect(made.body.workItem.project).toMatchObject({ ref: `${board}:tax`, name: "Tax" });
    filed = made.body.workItem.id;
    const shared = await as("POST", "/api/work-items", { title: "page", department: "ops:website" });
    expect(shared.body.workItem.project).toMatchObject({ ref: "ops:website" });
  });

  it("is answered for a board it does not hold as for one that does not exist", async () => {
    const answers = [];
    for (const ref of ["design:launch", "design:nothing", "nowhere:nothing"]) {
      const made = await as("POST", "/api/work-items", { title: "x", department: ref });
      const listed = await as("GET", `/api/work-items?department=${ref}`);
      answers.push([made, listed].map((reply) => ({ status: reply.status, body: reply.text.replaceAll(ref, "REF") })));
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(answers[0]![0]!.status).toBe(400);
    expect(answers[0]![0]!.body).toContain("project_unknown");
    expect(answers[0]![0]!.body).not.toContain("Launch");
  });

  it("lists by ref and reads the project of what it lists", async () => {
    const byDepartment = await as("GET", `/api/work-items?department=${board}:tax`);
    expect(byDepartment.status, byDepartment.text).toBe(200);
    expect(byDepartment.body.workItems.map((item: { id: string }) => item.id)).toEqual([filed]);
    expect(byDepartment.body.projects.map((p: { name: string }) => p.name)).toEqual(["Tax"]);
    const several = await as("GET", `/api/search/work-items?is.project=${board}:tax&is.project=ops:website&is.project=design:launch`);
    expect(several.body.total).toBe(2);
    expect(several.body.unavailable).toBe(1);
    expect(several.text).not.toContain("Launch");
    const detail = await as("GET", `/api/work-items/${filed}`);
    expect(detail.body.project).toMatchObject({ ref: `${board}:tax` });
  });

  it("is told nothing of a project on its person's own board once the Todo has left it", async () => {
    const store = await import("../../work-items/store.js");
    const made = await as("POST", "/api/work-items", { title: "leaving", department: `${board}:tax` });
    const id = made.body.workItem.id as string;
    store.updateWorkItem(id, { department: "ops" });
    const detail = await as("GET", `/api/work-items/${id}`);
    expect(detail.status, detail.text).toBe(200);
    expect(detail.text).not.toContain("Tax");
    expect(detail.text).not.toContain(`${board}:tax`);
  });

  it("is told nothing of a project on a board its person does not hold", async () => {
    const store = await import("../../work-items/store.js");
    const launch = h.db.prepare("SELECT id FROM projects WHERE department = 'design'").pluck().get() as string;
    const { id } = store.createWorkItem({ title: "arriving", department: "design", projectId: launch });
    store.updateWorkItem(id, { department: "ops" });
    const detail = await as("GET", `/api/work-items/${id}`);
    expect(detail.status, detail.text).toBe(200);
    expect(detail.text).not.toContain("Launch");
    expect((await h.operator("GET", `/api/work-items/${id}`)).text).toContain("Launch");
  });

  it("does not refile a Todo and makes no project", async () => {
    expect((await as("PATCH", `/api/work-items/${filed}`, { department: `${board}:-`, expectedVersion: 1 })).status).toBe(400);
    expect((await as("POST", `/api/work-items/${filed}/department`, { department: `${board}:-` })).status).toBe(404);
    expect((await as("POST", `/api/departments/${board}/projects`, { name: "More" })).status).toBe(404);
  });
});
