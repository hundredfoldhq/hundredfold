import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { home, stopRouteHarness } from "./todo-route-harness.js";
import { call, config, startProjectHarness, type ProjectHarness } from "./project-fixture.js";
import { clearPrivacy, grantEmployee, makePrivate } from "../../calendar/__tests__/private-boards-fixture.js";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../../mcp/toolkit.js";

/**
 * specs/018-todo-projects, T040 (contracts/mcp.md): what an agent's tools do with projects, driven through the real
 * tools and gateway routes. `vault` is a private board `insider` is granted on and `route-worker` is not on.
 */

for (const [department, name] of [["platform", "insider"], ["platform", "builder"]] as const) {
  fs.mkdirSync(path.join(home, "org", department), { recursive: true });
  fs.writeFileSync(path.join(home, "org", department, `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
}

type Result = Record<string, any>;
let h: ProjectHarness;
let tools: HundredfoldMcpTool[];
let website: { id: string; ref: string };

/** Every gateway request the tools make goes to the real routes, in process. */
const gatewayFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const reply = await call(init?.method ?? "GET", `${url.pathname}${url.search}`, typeof init?.body === "string" ? JSON.parse(init.body) : undefined, init?.headers as Record<string, string>);
  return { status: reply.status, headers: { get: (name: string) => reply.headers[name.toLowerCase()] ?? null }, text: async () => JSON.stringify(reply.body) } as unknown as Response;
}) as typeof fetch;

async function agent(employee: string): Promise<(name: string, args?: Record<string, unknown>) => Promise<Result>> {
  const { id } = h.session(employee);
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const ctx: HundredfoldMcpContext = { gatewayUrl: "http://localhost", token: "test-token", fetchFn: gatewayFetch, callerSessionId: id, sessionCapability: ensureSessionCapability(id) };
  return async (name, args = {}) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return (await tool.handler(args, ctx)) as Result;
  };
}

let builder: Awaited<ReturnType<typeof agent>>;

const departmentCount = () => h.db.prepare("SELECT COUNT(*) FROM departments").pluck().get() as number;
const todoCount = () => h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get() as number;
const create = async (title: string, department: string, extra: Record<string, unknown> = {}) =>
  (await builder("create_work_item", { title, department, ...extra })).workItem as Result;

beforeAll(async () => {
  h = await startProjectHarness();
  (await import("../org-registry.js")).refreshOrg(config());
  tools = (await import("../../mcp/work-item-tools.js")).buildWorkItemTools();
  h.workItems.ensureDepartmentRegistered("vault");
  website = await h.project("platform", "Website");
  await h.project("platform", "Billing");
  await h.project("vault", "Zebrafish");
  builder = await agent("builder");
}, 60_000);
afterAll(() => { clearPrivacy(h.db); return stopRouteHarness(); });

describe("an agent's Todo tools and projects", () => {
  it("lists departments with their projects", async () => {
    const rows = (await builder("list_departments")).departments as Result[];
    const platform = rows.find((row) => row.slug === "platform")!;
    expect(platform.projects).toEqual([
      { ref: "platform:billing", name: "Billing", description: null, openTodos: 0 },
      { ref: "platform:website", name: "Website", description: null, openTodos: 0 },
    ]);
  });

  it("creates a Todo in a project by ref, and names none where there is none", async () => {
    const filed = await create("landing page", "platform:website");
    expect(filed).toMatchObject({ department: "platform", project: "platform:website" });
    const plain = await create("plain", "platform");
    expect(plain.department).toBe("platform");
    expect(plain).not.toHaveProperty("project");
    const sub = await create("sub", "platform", { parentId: filed.id });
    expect(sub.project).toBe("platform:website");
  });

  it("refuses a ref with no such project, lists the department's, and makes nothing", async () => {
    const [departments, todos] = [departmentCount(), todoCount()];
    for (const call of [
      () => builder("create_work_item", { title: "x", department: "platform:webiste" }),
      () => builder("list_work_items", { department: "platform:webiste" }),
      () => builder("search_work_items", { department: "platform:webiste" }),
    ]) {
      await expect(call()).rejects.toThrow(/\(400\): No project platform:webiste\. List the department to see its projects\. Its projects: platform:billing \(Billing\), platform:website \(Website\)$/);
    }
    expect([departmentCount(), todoCount()]).toEqual([departments, todos]);
  });

  it("lists and searches one project, its sub-Todos included, with each row's ref", async () => {
    const root = await create("filter root", "platform:billing");
    await create("filter child", "platform", { parentId: root.id });
    await create("filter outside", "platform");
    for (const name of ["list_work_items", "search_work_items"]) {
      const page = await builder(name, { department: "platform:billing", sprint: "all" });
      expect((page.workItems as Result[]).map((row) => [row.title, row.project]).sort(), name)
        .toEqual([["filter child", "platform:billing"], ["filter root", "platform:billing"]]);
      expect((page.projects as Result[]).map((project) => project.ref), name).toEqual(["platform:billing", "platform:website"]);
    }
    const all = await builder("list_work_items", { text: "filter", sprint: "all" });
    expect((all.workItems as Result[]).find((row) => row.title === "filter outside")).not.toHaveProperty("project");
    expect(all).not.toHaveProperty("projects");
    const none = await builder("list_work_items", { department: "platform:-", text: "filter", sprint: "all" });
    expect((none.workItems as Result[]).map((row) => row.title)).toEqual(["filter outside"]);
  });

  it("gets a Todo and its tree with the project", async () => {
    const root = await create("tree root", "platform:website");
    const child = await create("tree child", "platform", { parentId: root.id });
    const plain = await create("tree plain", "platform");
    expect((await builder("get_work_item", { id: child.id })).project)
      .toEqual({ id: website.id, ref: "platform:website", name: "Website", archived: false });
    expect(await builder("get_work_item", { id: plain.id })).not.toHaveProperty("project");
    const tree = (await builder("get_work_item_tree", { id: root.id })).tree.root as Result;
    expect([tree.project, tree.children[0].project]).toEqual(["platform:website", "platform:website"]);
    expect((await builder("get_work_item_tree", { id: plain.id })).tree.root).not.toHaveProperty("project");
  });

  it("names the project after an edit, a status move and an assignment", async () => {
    const { id } = await create("written", "platform:website");
    for (const [name, args] of [
      ["edit_work_item", { id, title: "written again" }],
      ["assign_work_item", { id, assignee: "builder" }],
      ["update_work_item", { id, status: "executing" }],
    ] as const) {
      expect((await builder(name, args)).workItem.project, name).toBe("platform:website");
    }
    const plain = await create("written plain", "platform");
    expect((await builder("edit_work_item", { id: plain.id, title: "still plain" })).workItem).not.toHaveProperty("project");
  });

  it("moves a Todo between the projects of its department, and out of them", async () => {
    const { id } = await create("to file", "platform");
    expect(await builder("move_work_item_department", { id, department: "platform:website" }))
      .toMatchObject({ department: "platform", project: { from: null, to: "platform:website" } });
    expect(await builder("move_work_item_department", { id, department: "platform:billing" }))
      .toMatchObject({ project: { from: "platform:website", to: "platform:billing" } });
    expect(await builder("move_work_item_department", { id, department: "platform:-" }))
      .toMatchObject({ project: { from: "platform:billing", to: null } });
    expect(await builder("move_work_item_department", { id, department: "platform:-" })).not.toHaveProperty("project");
    await expect(builder("move_work_item_department", { id, department: "platform:nope" }))
      .rejects.toThrow(/Its projects: platform:billing \(Billing\), platform:website \(Website\)$/);
    await expect(builder("move_work_item_department", { id, department: "vault" })).rejects.toThrow(/refused \(403\)/);
  });

  it("answers the operator's archive with the project", async () => {
    const { id } = await create("to archive", "platform:website");
    const archived = await call("POST", `/api/work-items/${id}/archive`, {});
    expect(archived.body.workItem.project).toMatchObject({ ref: "platform:website" });
  });
});

describe("an agent and a private board's projects", () => {
  it("is told nothing of them when it is not on the board", async () => {
    clearPrivacy(h.db);
    makePrivate(h.db, "vault");
    grantEmployee(h.db, "vault", "insider");
    const outsider = await agent("builder");
    const rows = await outsider("list_departments");
    expect(JSON.stringify(rows)).not.toMatch(/zebrafish/i);
    for (const department of ["vault:zebrafish", "vault:nothing"]) {
      await expect(outsider("create_work_item", { title: "x", department }))
        .rejects.toThrow(new RegExp(`\\(400\\): No project ${department}\\. List the department to see its projects$`));
    }
  });

  it("is given them by naming the department when it is on the board", async () => {
    const insider = await agent("insider");
    const vault = ((await insider("list_departments")).departments as Result[]).find((row) => row.slug === "vault")!;
    expect(vault).toMatchObject({ projectsHidden: true });
    expect(vault).not.toHaveProperty("projects");
    const page = await insider("list_work_items", { department: "vault" });
    expect((page.projects as Result[]).map((project) => project.ref)).toEqual(["vault:zebrafish"]);
    // A refusal is not a successful answer, so it carries no private project even to a member.
    await expect(insider("create_work_item", { title: "x", department: "vault:nothing" }))
      .rejects.toThrow(/No project vault:nothing\. List the department to see its projects$/);
  });
});
