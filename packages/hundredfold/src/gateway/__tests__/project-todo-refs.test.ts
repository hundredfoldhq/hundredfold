import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stopRouteHarness } from "./todo-route-harness.js";
import { call, startProjectHarness, type ProjectHarness } from "./project-fixture.js";

/** specs/018-todo-projects, T011 and T012: refs on the Todo routes and lists, and `project` on their payloads. */

let h: ProjectHarness;
let website: { id: string; ref: string };

beforeAll(async () => {
  h = await startProjectHarness();
  website = await h.project("platform", "Website");
  await h.project("platform", "Billing");
  await h.project("growth", "Launch");
});
afterAll(stopRouteHarness);

const get = async (id: string) => (await call("GET", `/api/work-items/${id}`)).body;
const projectOf = async (id: string) => (await get(id)).project?.ref ?? null;
const ids = (reply: { body: { workItems: Array<{ id: string }> } }) => reply.body.workItems.map((item) => item.id).sort();
const registered = (slug: string) => h.db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(slug) !== undefined;
const version = async (id: string) => (await get(id)).workItem.version as number;
const patch = async (id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  call("PATCH", `/api/work-items/${id}`, { ...body, expectedVersion: await version(id) }, headers);

describe("creating a Todo by ref", () => {
  it("files it in the project and keeps the plain department", async () => {
    const made = await call("POST", "/api/work-items", { title: "menu", department: "platform:website" });
    expect(made.status).toBe(201);
    expect(made.body.workItem.department).toBe("platform");
    expect(made.body.workItem.project).toEqual({ id: website.id, ref: "platform:website", name: "Website", archived: false });
    const none = await call("POST", "/api/work-items", { title: "loose", department: "platform:-" });
    expect(none.body.workItem.project).toBeNull();
  });

  it("refuses a project for a sub-Todo, naming the root", async () => {
    const root = await h.todo("root", "platform:website");
    const reply = await call("POST", "/api/work-items", { title: "child", parentId: root, department: "platform:billing" });
    expect([reply.status, reply.body.code]).toEqual([400, "project_on_subtask"]);
    expect(reply.body.error).toContain(root);
  });

  it("answers one text for an unknown project and an unknown department, and makes nothing", async () => {
    const before = h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get();
    const wrong = await call("POST", "/api/work-items", { title: "x", department: "platform:nope" });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ error: "No project platform:nope. List the department to see its projects", code: "project_unknown" });
    expect(wrong.body.projects.map((p: { ref: string }) => p.ref)).toEqual(["platform:billing", "platform:website"]);
    const typo = await call("POST", "/api/work-items", { title: "x", department: "platfrom:website" });
    expect(typo.body).toEqual({ error: "No project platfrom:website. List the department to see its projects", code: "project_unknown" });
    expect(registered("platfrom")).toBe(false);
    expect(registered("platfrom:website")).toBe(false);
    expect(h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get()).toBe(before);
  });

  it("refuses a `project` key", async () => {
    const reply = await call("POST", "/api/work-items", { title: "x", department: "platform", project: "platform:website" });
    expect(reply.status).toBe(400);
    expect(reply.body.error).toContain("Unsupported field: project");
  });
});

describe("changing a Todo's project", () => {
  it("is open to whoever may change its labels, who still may not move it between departments", async () => {
    const creator = h.session("route-worker");
    const made = await call("POST", "/api/work-items", { title: "mine", department: "platform" }, creator.headers);
    const id = made.body.workItem.id as string;
    const filed = await patch(id, { department: "platform:website" }, creator.headers);
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    expect(filed.body.workItem.project.ref).toBe("platform:website");
    expect((await patch(id, { department: "growth:launch" }, creator.headers)).status).toBe(403);
    expect((await patch(id, { department: "growth" }, creator.headers)).status).toBe(403);
    expect(await projectOf(id)).toBe("platform:website");
  });

  it("is refused to an agent that may not change its labels", async () => {
    const id = await h.todo("operator's", "platform");
    const other = h.session("route-worker");
    expect((await patch(id, { department: "platform:website" }, other.headers)).status).toBe(403);
    expect(await projectOf(id)).toBeNull();
  });

  it("leaves a project with `<department>:-`, and `<department>` alone changes nothing", async () => {
    const id = await h.todo("in and out", "platform:website");
    expect((await patch(id, { department: "platform" })).status).toBe(200);
    expect(await projectOf(id)).toBe("platform:website");
    expect((await patch(id, { department: "platform:-" })).status).toBe(200);
    expect(await projectOf(id)).toBeNull();
  });

  it("moves departments into a named project, or into none", async () => {
    const id = await h.todo("moving", "platform:website");
    expect((await patch(id, { department: "growth:launch" })).body.workItem.project.ref).toBe("growth:launch");
    expect((await patch(id, { department: "platform" })).body.workItem.project).toBeNull();
  });

  it("replays a move by ref under its idempotency key", async () => {
    const id = await h.todo("retried", "platform:website");
    const body = { department: "growth:launch", expectedVersion: await version(id), idempotencyKey: "retry-the-move" };
    expect((await call("PATCH", `/api/work-items/${id}`, body)).status).toBe(200);
    const again = await call("PATCH", `/api/work-items/${id}`, body);
    expect([again.status, again.body.replayed, again.body.workItem.project.ref]).toEqual([200, true, "growth:launch"]);
  });

  it("answers the move route with the project before and after", async () => {
    const creator = h.session("route-worker");
    const made = await call("POST", "/api/work-items", { title: "moved by route", department: "platform:website" }, creator.headers);
    const id = made.body.workItem.id as string;
    const within = await call("POST", `/api/work-items/${id}/department`, { department: "platform:billing" }, creator.headers);
    expect(within.status, JSON.stringify(within.body)).toBe(200);
    expect(within.body.project).toMatchObject({ from: { ref: "platform:website", name: "Website" }, to: { ref: "platform:billing", name: "Billing" } });
    expect((await call("POST", `/api/work-items/${id}/department`, { department: "growth:launch" }, creator.headers)).status).toBe(403);
    expect((await call("POST", `/api/work-items/${id}/department`, { department: "platform:-", includeSubtasks: true }, creator.headers)).status).toBe(403);
    const moved = await call("POST", `/api/work-items/${id}/department`, { department: "growth" });
    expect(moved.body.project).toMatchObject({ from: { ref: "platform:billing" }, to: null });
    expect((await call("POST", `/api/work-items/${id}/department`, { department: "growth", project: "growth:launch" })).status).toBe(400);
  });
});

describe("the move route, asked for a project", () => {
  const move = (id: string, headers: Record<string, string>) => call("POST", `/api/work-items/${id}/department`, { department: "platform:website" }, headers);

  it("is refused to an agent that may not change the Todo's labels", async () => {
    const id = await h.todo("not theirs", "platform");
    const reply = await move(id, h.session("route-worker").headers);
    expect([reply.status, reply.body.error]).toEqual([403, "changing a Todo's project requires the operator, the item creator, or the assignee"]);
    expect(await projectOf(id)).toBeNull();
  });

  it("is refused to a session that was detached from the Todo", async () => {
    const agent = h.session("route-worker");
    const made = await call("POST", "/api/work-items", { title: "detached", department: "platform" }, agent.headers);
    const id = made.body.workItem.id as string;
    h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(id, agent.id);
    expect((await call("POST", `/api/work-items/${id}/sessions/${agent.id}/detach`, {})).status).toBe(200);
    const reply = await move(id, agent.headers);
    expect([reply.status, reply.body.code]).toEqual([403, "SESSION_DETACHED_FROM_TODO"]);
    expect(await projectOf(id)).toBeNull();
  });
});

describe("listing by ref", () => {
  let filed: string;
  let child: string;
  let loose: string;
  let launch: string;

  beforeAll(async () => {
    h.db.exec("DELETE FROM work_item_projects");
    h.db.prepare("UPDATE work_items SET department = 'attic' WHERE department IN ('platform', 'growth')").run();
    filed = await h.todo("filed", "platform:website");
    child = await h.todo("child elsewhere", "growth", { parentId: filed });
    loose = await h.todo("loose", "platform");
    launch = await h.todo("launching", "growth:launch");
  });

  it.each(["/api/work-items", "/api/search/work-items"])("%s: a project ref matches through the root, and `:-` is what is in none", async (route) => {
    expect(ids(await call("GET", `${route}?department=platform:website`))).toEqual([filed, child].sort());
    expect(ids(await call("GET", `${route}?department=platform:website&rootsOnly=true`))).toEqual([filed]);
    expect(ids(await call("GET", `${route}?department=platform:-`))).toEqual([loose]);
  });

  it.each(["/api/work-items", "/api/search/work-items"])("%s: a `department` ref that does not resolve is refused, not an empty page", async (route) => {
    const reply = await call("GET", `${route}?department=platform:nope`);
    expect([reply.status, reply.body.code]).toEqual([400, "project_unknown"]);
  });

  it("takes several refs, counts the ones that are not available and shows the rest", async () => {
    const both = await call("GET", "/api/work-items?is.project=platform:website&is.project=growth:launch&rootsOnly=true");
    expect(ids(both)).toEqual([filed, launch].sort());
    expect(both.body.unavailable).toBeUndefined();
    const kept = await call("GET", "/api/work-items?is.project=platform:website&is.project=platform:nope&is.project=gone:x&rootsOnly=true");
    expect([ids(kept), kept.body.unavailable]).toEqual([[filed], 2]);
    const none = await call("GET", "/api/work-items?is.project=platform:nope&is.project=platform");
    expect([ids(none), none.body.total, none.body.unavailable]).toEqual([[], 0, 2]);
    const not = await call("GET", "/api/work-items?not.project=platform:website&not.project=platform:nope&rootDepartment=platform");
    expect([ids(not), not.body.unavailable]).toEqual([[loose], 1]);
    expect((await call("GET", `/api/work-items?${Array.from({ length: 51 }, (_, i) => `is.project=a:${i}`).join("&")}`)).status).toBe(400);
  });

  it("carries the department's projects beside a page that names exactly one", async () => {
    for (const query of ["department=platform", "rootDepartment=platform", "is.project=platform:website", "department=platform:-"]) {
      const page = await call("GET", `/api/work-items?${query}`);
      expect(page.body.projects.map((p: { ref: string }) => p.ref), query).toEqual(["platform:billing", "platform:website"]);
    }
    for (const query of ["", "is.project=platform:website&is.project=growth:launch", "department=nowhere"]) {
      expect((await call("GET", `/api/work-items?${query}`)).body.projects, query).toBeUndefined();
    }
  });

  it("names the root's project on compact, full, batch and tree payloads", async () => {
    const expected = { id: website.id, ref: "platform:website", name: "Website", archived: false };
    const page = await call("GET", "/api/work-items?department=platform:website");
    expect(page.body.workItems.map((item: { project: unknown }) => item.project)).toEqual([expected, expected]);
    expect((await get(child)).project).toEqual(expected);
    expect((await get(loose)).project).toBeNull();
    const batch = await call("GET", `/api/work-items?ids=${child},${loose}`);
    expect(batch.body.workItems.map((row: { project: unknown }) => row.project)).toEqual([expected, null]);
    const tree = await call("GET", `/api/work-items/${filed}/tree`);
    expect([tree.body.tree.root.project, tree.body.tree.root.children[0].project]).toEqual([expected, expected]);
    const trees = await call("GET", `/api/work-items/trees?ids=${loose}`);
    expect(trees.body.trees[loose].root.project).toBeNull();
  });
});
