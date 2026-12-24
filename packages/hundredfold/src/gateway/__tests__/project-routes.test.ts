import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stopRouteHarness } from "./todo-route-harness.js";
import { call, startProjectHarness, type ProjectHarness } from "./project-fixture.js";

/** specs/018-todo-projects, T010: the project routes, their errors and who may write them. */

let h: ProjectHarness;

beforeAll(async () => {
  h = await startProjectHarness();
});
afterAll(stopRouteHarness);

const KEYS = ["archived", "archivedAt", "department", "description", "id", "name", "openTodos", "ref", "slug", "todos"];

describe("the project routes", () => {
  it("makes a project and answers it with its ref and counts", async () => {
    const made = await call("POST", "/api/departments/platform/projects", { name: "Website", description: "The public site" });
    expect(made.status).toBe(201);
    expect(Object.keys(made.body).sort()).toEqual(KEYS);
    expect(made.body).toMatchObject({ ref: "platform:website", department: "platform", slug: "website", name: "Website", description: "The public site", archived: false, archivedAt: null, openTodos: 0, todos: 0 });
  });

  it("lists by department then name, leaving archived ones out unless asked", async () => {
    await h.project("growth", "Launch");
    const billing = await h.project("platform", "Billing");
    await call("POST", `/api/projects/${billing.id}/archive`);
    const listed = await call("GET", "/api/projects");
    expect(listed.status).toBe(200);
    expect(listed.body.projects.map((p: { ref: string }) => p.ref)).toEqual(["growth:launch", "platform:website"]);
    const all = await call("GET", "/api/projects?department=platform&includeArchived=true");
    expect(all.body.projects.map((p: { ref: string }) => p.ref)).toEqual(["platform:billing", "platform:website"]);
    expect((await call("GET", "/api/projects?department=nowhere")).body).toEqual({ projects: [] });
  });

  it("renames without changing the ref, and brings an archived one back", async () => {
    const made = await h.project("platform", "Docs");
    const renamed = await call("PATCH", `/api/projects/${made.id}`, { name: "Handbook", description: null });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: "Handbook", ref: "platform:docs" });
    const archived = await call("POST", `/api/projects/${made.id}/archive`, {});
    expect(archived.body).toMatchObject({ archived: true, archivedAt: expect.any(String) });
    const back = await call("POST", `/api/projects/${made.id}/unarchive`);
    expect(back.body).toMatchObject({ archived: false, archivedAt: null });
  });

  it("asks before archiving a project with open Todos, giving the count", async () => {
    const made = await h.project("platform", "Busy");
    await h.todo("still open", "platform:busy");
    const asked = await call("POST", `/api/projects/${made.id}/archive`);
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ code: "project_has_open_todos", openTodos: 1 });
    expect((await call("POST", `/api/projects/${made.id}/archive`, { confirm: true })).status).toBe(200);
    const filed = await call("POST", "/api/work-items", { title: "too late", department: "platform:busy" });
    expect(filed.status).toBe(409);
    expect(filed.body.code).toBe("project_archived");
  });

  it.each([
    [{ name: "" }, 400, "project_invalid_name"],
    [{ name: "two\nlines" }, 400, "project_invalid_name"],
    [{ name: "x".repeat(81) }, 400, "project_invalid_name"],
    [{ name: 7 }, 400, "project_invalid_name"],
    [{ name: "Long", description: "x".repeat(2001) }, 400, "project_invalid_description"],
    [{ name: "WEBSITE" }, 409, "project_name_taken"],
  ])("refuses %j", async (body, status, code) => {
    const reply = await call("POST", "/api/departments/platform/projects", body);
    expect([reply.status, reply.body.code]).toEqual([status, code]);
  });

  it("answers the plain 404 for a project or department that is not there, and registers no typed name", async () => {
    for (const url of ["/api/projects/prj_000000000000", "/api/projects/nothing"]) {
      expect(await call("PATCH", url, { name: "x" })).toMatchObject({ status: 404, body: { error: "Not found" } });
    }
    expect(await call("POST", "/api/departments/platfrom/projects", { name: "Typo" })).toMatchObject({ status: 404, body: { error: "Not found" } });
    expect(h.db.prepare("SELECT 1 FROM departments WHERE slug = 'platfrom'").get()).toBeUndefined();
  });

  it("refuses a project in an archived department", async () => {
    h.workItems.ensureDepartmentRegistered("retired");
    await call("POST", "/api/departments/retired/archive", { confirm: true });
    const reply = await call("POST", "/api/departments/retired/projects", { name: "Late" });
    expect([reply.status, reply.body.code]).toEqual([409, "department-archived"]);
  });

  it("is written by the operator alone: a session is refused every write", async () => {
    const agent = h.session("route-worker");
    const made = await h.project("platform", "Locked");
    for (const [method, url] of [["POST", "/api/departments/platform/projects"], ["PATCH", `/api/projects/${made.id}`], ["POST", `/api/projects/${made.id}/archive`], ["POST", `/api/projects/${made.id}/unarchive`]]) {
      expect((await call(method!, url!, { name: "by an agent" }, agent.headers)).status, `${method} ${url}`).toBe(403);
    }
    expect((await call("GET", "/api/projects?department=platform", undefined, agent.headers)).status).toBe(200);
  });

  it("gives each department row its projects", async () => {
    const listed = await call("GET", "/api/departments");
    const platform = listed.body.departments.find((row: { slug: string }) => row.slug === "platform");
    expect(platform.projects.map((p: { ref: string }) => p.ref)).toContain("platform:website");
    expect(platform.projects.map((p: { ref: string }) => p.ref)).not.toContain("platform:billing");
    expect(Object.keys(platform.projects[0]).sort()).toEqual(["description", "name", "openTodos", "ref"]);
    const one = await call("GET", "/api/departments/growth");
    expect(one.body.department.projects).toEqual([{ ref: "growth:launch", name: "Launch", description: null, openTodos: 0 }]);
  });
});
