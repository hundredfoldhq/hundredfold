import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, call, context, home, sessionOf, startScopedHarness } from "./department-scope-harness.js";
import { writeEmployeeFile } from "./department-fixtures.js";
import { stopRouteHarness } from "./todo-route-harness.js";

/** specs/018-todo-projects, T013: a session of a department-scoped employee, with projects in three departments. */

let dev: ReturnType<typeof as>;

beforeAll(async () => {
  const { workItems } = await startScopedHarness();
  for (const slug of ["side-project", "engineering"]) workItems.ensureDepartmentRegistered(slug);
  await call("POST", "/api/departments/side-project/projects", { name: "Ship" });
  await call("POST", "/api/departments/engineering/projects", { name: "Secret rewrite" });
  dev = as((await sessionOf("side-dev")).id);
}, 60_000);
afterAll(stopRouteHarness);

const same = (reply: { status: number; body: unknown }, ref: string) => ({ status: reply.status, body: JSON.stringify(reply.body).replaceAll(ref, "REF") });

describe("a scoped session", () => {
  it("creates a Todo in a project of its own department", async () => {
    const made = await dev("POST", "/api/work-items", { title: "build", department: "side-project:ship" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.workItem).toMatchObject({ department: "side-project", project: { ref: "side-project:ship" } });
    const none = await dev("POST", "/api/work-items", { title: "plain", department: "engineering" });
    expect(none.body.workItem).toMatchObject({ department: "side-project", project: null });
  });

  it("is answered alike for another department's project, an unknown one and an unknown department", async () => {
    const id = (await dev("POST", "/api/work-items", { title: "to move", department: "side-project" })).body.workItem.id as string;
    const version = (await dev("GET", `/api/work-items/${id}`)).body.workItem.version;
    const ask = async (ref: string) => [
      same(await dev("POST", "/api/work-items", { title: "x", department: ref }), ref),
      same(await dev("PATCH", `/api/work-items/${id}`, { department: ref, expectedVersion: version }), ref),
      same(await dev("POST", `/api/work-items/${id}/department`, { department: ref }), ref),
      same(await dev("GET", `/api/work-items?department=${ref}`), ref),
      same(await dev("GET", `/api/search/work-items?department=${ref}`), ref),
    ];
    const unknown = await ask("nowhere:nothing");
    expect(unknown.map((reply) => reply.status)).toEqual([400, 400, 400, 400, 400]);
    expect(await ask("engineering:secret-rewrite")).toEqual(unknown);
    expect(await ask("engineering:nothing")).toEqual(unknown);
  });

  it("lists and is listed only its own department's projects", async () => {
    for (const url of ["/api/projects", "/api/departments", "/api/work-items?is.project=engineering:secret-rewrite&is.project=side-project:ship"]) {
      const reply = await dev("GET", url);
      expect(reply.status, url).toBe(200);
      expect(JSON.stringify(reply.body), url).not.toMatch(/Secret rewrite|secret-rewrite/);
      expect(JSON.stringify(reply.body), url).toContain("side-project:ship");
    }
    expect((await dev("GET", "/api/projects?department=engineering")).body).toEqual({ projects: [] });
    expect((await dev("GET", "/api/work-items?is.project=engineering:secret-rewrite")).body).toMatchObject({ total: 0, unavailable: 1 });
    expect((await dev("POST", "/api/departments/side-project/projects", { name: "no" })).status).toBe(403);
  });

  it("is told no other department's project by a Todo's history", async () => {
    const made = await call("POST", "/api/work-items", { title: "arrived", department: "engineering:secret-rewrite" });
    const id = made.body.workItem.id as string;
    await call("POST", `/api/work-items/${id}/department`, { department: "side-project:ship" });
    const read = await dev("GET", `/api/work-items/${id}`);
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).not.toMatch(/Secret rewrite|secret-rewrite/);
    const changes = read.body.events.filter((event: { kind: string }) => event.kind === "project_changed");
    expect(changes.map((event: { detail: { project: { name: string } | null; from: unknown } }) => [event.detail.project?.name ?? null, event.detail.from]))
      .toEqual([["Ship", null]]);
  });

  it("is told nothing of a Todo moved to another department by a create it sends again", async () => {
    const send = () => dev("POST", "/api/work-items", { title: "handover", department: "side-project", idempotencyKey: "handover-1" });
    const id = (await send()).body.workItem.id as string;
    expect((await call("POST", `/api/work-items/${id}/department`, { department: "engineering:secret-rewrite" })).status).toBe(200);
    const again = await send();
    expect([again.status, JSON.stringify(again.body).includes("secret-rewrite")], JSON.stringify(again.body)).toEqual([409, false]);
  });
});

describe("a scoped session whose agent has moved out", () => {
  it("is refused whatever ref it gives, and told no project of the department it left", async () => {
    const refresh = async () => (await import("../org-registry.js")).refreshOrg(context.getConfig());
    writeEmployeeFile("side-project", "mover-dev", { department: "side-project" });
    await refresh();
    const mover = as((await sessionOf("mover-dev")).id);
    const id = (await mover("POST", "/api/work-items", { title: "mine", department: "side-project" })).body.workItem.id as string;
    fs.rmSync(path.join(home, "org", "side-project", "mover-dev.yaml"));
    writeEmployeeFile("engineering", "mover-dev");
    await refresh();
    for (const ref of ["side-project:nope", "side-project:ship"]) {
      const asked: Array<[string, string, unknown?]> = [
        ["GET", `/api/work-items?department=${ref}`],
        ["GET", `/api/search/work-items?department=${ref}`],
        ["POST", "/api/work-items", { title: "x", department: ref }],
        ["PATCH", `/api/work-items/${id}`, { department: ref, expectedVersion: 1 }],
        ["POST", `/api/work-items/${id}/department`, { department: ref }],
      ];
      for (const [method, url, body] of asked) {
        const reply = await mover(method, url, body);
        expect([method, url, reply.status]).toEqual([method, url, 403]);
        expect(reply.body.error).toMatch(/This department-scoped session cannot act/);
        expect(reply.body).not.toHaveProperty("projects");
      }
    }
  });
});
