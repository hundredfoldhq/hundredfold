import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { firstUserMessage, home, stopRouteHarness } from "./todo-route-harness.js";
import { call, config, startProjectHarness, type ProjectHarness } from "./project-fixture.js";

/**
 * specs/018-todo-projects, T041 (FR-014): the brief of a session started on a Todo names the project and gives its
 * description, and a Todo in no project adds nothing to it.
 */

for (const [department, name] of [["platform", "builder"], ["platform", "second"], ["diary", "aide"]] as const) {
  fs.mkdirSync(path.join(home, "org", department), { recursive: true });
  fs.writeFileSync(path.join(home, "org", department, `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
}

const ABOUT = "Landing pages and the docs site.\nShip on Fridays.";
const BRIEF = `Project: Website (platform:website)\n\nProject description:\n${ABOUT}`;

let h: ProjectHarness;

beforeAll(async () => {
  h = await startProjectHarness();
  (await import("../org-registry.js")).refreshOrg(config());
  for (const [department, name, description] of [["platform", "Website", ABOUT], ["platform", "Billing", null]] as const) {
    const made = await call("POST", `/api/departments/${department}/projects`, { name, ...(description ? { description } : {}) });
    expect(made.status).toBe(201);
  }
}, 60_000);
afterAll(stopRouteHarness);

async function dispatched(id: string): Promise<string> {
  const started = await call("POST", `/api/work-items/${id}/dispatch`, {});
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return firstUserMessage(h.registry, started.body.sessionId);
}

async function delegated(workItemId: string, extra: Record<string, unknown> = {}): Promise<{ sessionId: string; brief: string }> {
  const reply = await call("POST", "/api/delegations", { task: "Do the work.", employee: "builder", workItemId, ...extra });
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
  return { sessionId: reply.body.sessionId, brief: firstUserMessage(h.registry, reply.body.sessionId) };
}

describe("the Dispatcher's brief", () => {
  it("names the project and gives its description, between the Todo's facts and its body", async () => {
    const id = await h.todo("Hero banner", "platform:website", { body: "Make it big." });
    expect(await dispatched(id)).toBe(
      `Dispatch Todo ${id}.\n\nTitle: Hero banner\n\nStatus: backlog\n\nAssignee: (none)\n\n${BRIEF}\n\nBody:\nMake it big.`,
    );
  });

  it("names a sub-Todo's root's project", async () => {
    const root = await h.todo("Site", "platform:billing");
    const child = await h.todo("Part", "platform", { parentId: root });
    expect(await dispatched(child)).toContain("Assignee: (none)\n\nProject: Billing (platform:billing)\n\nBody: (none)");
  });

  it("is as it was for a Todo in no project", async () => {
    const id = await h.todo("Loose end", "platform");
    expect(await dispatched(id)).toBe(`Dispatch Todo ${id}.\n\nTitle: Loose end\n\nStatus: backlog\n\nAssignee: (none)\n\nBody: (none)`);
  });
});

describe("a delegation's brief", () => {
  it("adds the project after the task, in a new session and in the delegate's live one", async () => {
    const id = await h.todo("Footer", "platform:website");
    const first = await delegated(id);
    expect(first.brief).toBe(`Do the work.\n\n${BRIEF}`);
    const again = await call("POST", "/api/delegations", { task: "And again.", employee: "builder", workItemId: id });
    expect(again.body.sessionId, JSON.stringify(again.body)).toBe(first.sessionId);
    const landed = h.db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? ORDER BY rowid DESC LIMIT 1")
      .pluck().get(first.sessionId) as string;
    expect(JSON.parse(landed).message).toContain(`And again.\n\n${BRIEF}`);
  });

  it("is the task alone for a Todo in no project, and for one the delegation makes", async () => {
    const id = await h.todo("Header", "platform");
    expect((await delegated(id, { employee: "second" })).brief).toBe("Do the work.");
    const made = await call("POST", "/api/delegations", { task: "Something new.", employee: "second" });
    expect(firstUserMessage(h.registry, made.body.sessionId)).toBe("Something new.");
  });
});

describe("a person's own agent's brief", () => {
  it("names the project of its person's personal board, behind the private notice", async () => {
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    const { recordPersonalEmployee, fingerprintOf } = await import("../../calendar/privacy/personal-employees.js");
    h.workItems.ensureDepartmentRegistered("diary");
    await call("POST", "/api/departments/diary/projects", { name: "House move" });
    recordPersonalEmployee(h.db, { employee: "aide", department: "diary", person: "@operator", fingerprint: fingerprintOf({ persona: "test", engine: "codex", model: "gpt-5.6-sol" }) });
    makePrivate(h.db, "diary", { personalOwner: "@operator" });
    const id = await h.todo("Pack", "diary:house-move");
    expect((await call("POST", `/api/work-items/${id}/assign`, { assignee: "aide" })).status).toBe(200);
    const brief = await dispatched(id);
    expect(brief.startsWith('PRIVATE BOARD "diary"')).toBe(true);
    expect(brief).toContain("Status: backlog\n\nProject: House move (diary:house-move)\n\nBody: (none)");
  });
});
