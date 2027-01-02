import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { home, stopRouteHarness } from "./todo-route-harness.js";
import { call, config, startProjectHarness, type ProjectHarness } from "./project-fixture.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";

/**
 * specs/018-todo-projects, T015 to T016: a private board's project names, descriptions and existence. `vault` is a
 * private board `insider` is granted on and `route-worker` is not on; `diary` is the operator's personal board, with
 * their own agent `aide`.
 */

const NAME = "Zebrafish wedding";
const OWN = "Walrus returns";
const write = (department: string, name: string) => {
  fs.mkdirSync(path.join(home, "org", department), { recursive: true });
  fs.writeFileSync(path.join(home, "org", department, `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
};
write("platform", "insider");
write("diary", "aide");

let h: ProjectHarness;
let secret: { id: string; ref: string };
let outsider: Record<string, string>;

beforeAll(async () => {
  h = await startProjectHarness();
  (await import("../org-registry.js")).refreshOrg(config());
  for (const slug of ["vault", "diary"]) h.workItems.ensureDepartmentRegistered(slug);
  secret = await h.project("vault", NAME);
  await h.project("diary", OWN);
  await h.project("platform", "Website");
  const { recordPersonalEmployee, fingerprintOf } = await import("../../calendar/privacy/personal-employees.js");
  recordPersonalEmployee(h.db, { employee: "aide", department: "diary", person: "@operator", fingerprint: fingerprintOf({ persona: "test", engine: "codex", model: "gpt-5.6-sol" }) });
});
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(h.db);
  makePrivate(h.db, "vault");
  grantEmployee(h.db, "vault", "insider");
  makePrivate(h.db, "diary", { personalOwner: "@operator" });
  outsider = h.session("route-worker").headers;
});

const marksOf = (id: string) => h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY 1").pluck().all(id) as string[];
const get = (url: string, headers: Record<string, string> = {}) => call("GET", url, undefined, headers);
const departmentRow = async (slug: string, headers: Record<string, string>) =>
  (await get("/api/departments", headers)).body.departments.find((row: { slug: string }) => row.slug === slug);
const leaks = (body: unknown) => /zebrafish|walrus/i.test(JSON.stringify(body));

describe("a caller who is not on a private board", () => {
  it("finds its project's name, description and existence nowhere", async () => {
    for (const url of [
      "/api/projects", "/api/projects?department=vault&includeArchived=true", "/api/departments", "/api/departments/vault",
      "/api/work-items?department=vault", "/api/work-items?rootDepartment=vault", `/api/work-items?is.project=${secret.ref}`,
      "/api/search/work-items?rootDepartment=vault",
    ]) {
      const reply = await get(url, outsider);
      expect(leaks(reply.body), url).toBe(false);
      expect((reply.body.projects ?? []).filter((p: { ref: string }) => p.ref.startsWith("vault:")), url).toEqual([]);
    }
    // The board itself is not listed to them, so neither is that it has projects.
    expect(await departmentRow("vault", outsider)).toBeUndefined();
    expect((await get("/api/departments/vault", outsider)).status).toBe(404);
  });

  it("is answered for its ref exactly as for one that does not exist, on every route that takes one", async () => {
    const answers = async (ref: string) => [
      await get(`/api/work-items?department=${ref}`, outsider),
      await get(`/api/search/work-items?department=${ref}`, outsider),
      await call("POST", "/api/work-items", { title: "probe", department: ref }, outsider),
    ].map((reply) => ({ status: reply.status, body: JSON.parse(JSON.stringify(reply.body).replaceAll(ref, "REF")) }));
    const unknown = await answers("vault:nothing");
    expect(unknown[0]).toEqual({ status: 400, body: { error: "No project REF. List the department to see its projects", code: "project_unknown" } });
    expect(await answers(secret.ref)).toEqual(unknown);
    expect(await answers("nowhere:nothing")).toEqual(unknown);
    const filtered = await get(`/api/work-items?is.project=${secret.ref}`, outsider);
    expect([filtered.body.total, filtered.body.unavailable]).toEqual([0, 1]);
  });
});

describe("a session on the board", () => {
  it("is told its projects are hidden by a listing nobody narrowed, and is not marked by it or by a refused ref", async () => {
    const insider = h.session("insider");
    expect(await departmentRow("vault", insider.headers)).toMatchObject({ projectsHidden: true });
    expect(await departmentRow("vault", insider.headers)).not.toHaveProperty("projects");
    const listed = await get("/api/projects", insider.headers);
    expect(leaks(listed.body)).toBe(false);
    const refused = await get("/api/work-items?department=vault:nothing", insider.headers);
    expect(refused.body).not.toHaveProperty("projects");
    expect((await call("POST", "/api/work-items", { title: "probe", department: "vault:nothing" }, insider.headers)).body).not.toHaveProperty("projects");
    expect(marksOf(insider.id)).toEqual([]);
  });

  it.each([
    ["the project list, naming it", "/api/projects?department=vault"],
    ["the department, by name", "/api/departments/vault"],
    ["a Todo list naming it, empty as it is", "/api/work-items?department=vault"],
    ["a list by the project's ref", "/api/work-items?is.project=vault:zebrafish-wedding"],
  ])("reads them through %s, and is marked", async (_name, url) => {
    const insider = h.session("insider");
    const reply = await get(url, insider.headers);
    expect(reply.status).toBe(200);
    expect(leaks(reply.body)).toBe(true);
    expect(marksOf(insider.id)).toEqual(["vault"]);
  });

  it.each(["department", "is.project"])("sees the Todos of a private project it names by `%s`", async (param) => {
    const id = await h.todo(`listed by ${param}`, secret.ref);
    for (const route of ["/api/work-items", "/api/search/work-items"]) {
      const reply = await get(`${route}?${param}=${secret.ref}&sprint=all`, h.session("insider").headers);
      expect(reply.body.workItems.map((item: { id: string }) => item.id), route).toContain(id);
    }
  });

  it("is told by the answer that it carries private content", async () => {
    const insider = h.session("insider");
    const { PRIVATE_NOTICE_KEY } = await import("../../calendar/privacy/notice.js");
    expect((await get("/api/projects?department=vault", insider.headers)).body).toHaveProperty(PRIVATE_NOTICE_KEY);
  });
});

describe("a create sent again", () => {
  it("says nothing of a Todo since put in a project of a private board its sender is not on", async () => {
    const send = () => call("POST", "/api/work-items", { title: "rsvp", department: "vault", idempotencyKey: "rsvp-1" }, outsider);
    const made = await send();
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id, version } = made.body.workItem;
    expect((await call("PATCH", `/api/work-items/${id}`, { department: secret.ref, expectedVersion: version })).status).toBe(200);
    const again = await send();
    expect([again.status, leaks(again.body), JSON.stringify(again.body).includes(id)], JSON.stringify(again.body)).toEqual([409, false, false]);
  });
});

describe("writing a private board's projects", () => {
  it("answers somebody else's personal board as one that is not there, to the operator too", async () => {
    h.workItems.ensureDepartmentRegistered("theirs");
    const theirs = await h.project("theirs", "Penguin post");
    makePrivate(h.db, "theirs", { personalOwner: "user:someone-else" });
    for (const [method, url] of [["POST", "/api/departments/theirs/projects"], ["PATCH", `/api/projects/${theirs.id}`], ["POST", `/api/projects/${theirs.id}/archive`]]) {
      expect(await call(method!, url!, { name: "x" }), url).toMatchObject({ status: 404, body: { error: "Not found" } });
    }
    expect((await get("/api/projects?department=theirs")).body).toEqual({ projects: [] });
  });
});

describe("a person's own agent", () => {
  it("is given that person's personal board's projects without asking, and no other private board's", async () => {
    const aide = h.session("aide");
    expect((await departmentRow("diary", aide.headers)).projects.map((p: { name: string }) => p.name)).toEqual([OWN]);
    const listed = await get("/api/projects", aide.headers);
    expect(listed.body.projects.map((p: { name: string }) => p.name)).toContain(OWN);
    expect(JSON.stringify(listed.body)).not.toContain(NAME);
    expect(await departmentRow("vault", aide.headers)).not.toHaveProperty("projects");
  });

  it("is the only one told of that personal board at all", async () => {
    expect(await departmentRow("diary", outsider)).toBeUndefined();
    expect(leaks((await get("/api/projects", h.session("insider").headers)).body)).toBe(false);
  });
});

describe("live frames", () => {
  const frame = { entity: "project", action: "updated", id: "prj_000000000000" };
  const delivered = async (department: string, reader: import("../../calendar/privacy/readable.js").Reader) => {
    const { privateFrameFilter } = await import("../../calendar/privacy/feed.js");
    const filter = privateFrameFilter(h.db, "company:changed", { ...frame, department });
    return filter ? filter(reader) !== null : true;
  };

  it("reach only those who may read the project's department", async () => {
    expect(await delivered("vault", { kind: "nobody" })).toBe(false);
    expect(await delivered("vault", { kind: "person", slots: ["user:someone-else"] })).toBe(false);
    expect(await delivered("vault", { kind: "person", slots: ["@operator"] })).toBe(true);
    expect(await delivered("platform", { kind: "nobody" })).toBe(true);
  });
});
