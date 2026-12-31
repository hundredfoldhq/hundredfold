import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import { asOwner, confirm, makeOwner, startWorld, type Owner } from "./operator-world.js";
import { pathsOf, readRoutes, type Ids } from "./project-sweep-surfaces.js";

/**
 * An instance owner who is not on a private board is told of it nowhere: not its slug, not its name, not who is on it
 * (FR-073). Two owner accounts, the first confirmed as the operator, each with a board of their own and neither on the
 * other's; and a department with an agent of its own, open until the operator makes it private.
 */

let h: BoardHarness;
let a: Owner;
let b: Owner;
let mel: Member;
let openBefore: any[];
let movedOff: string;
let openRoot: string;
let movedRoot: string;

const A_BOARDS = /heron.?merger|kestrel.?unit|plover.?cell/i;
const B_BOARDS = /osprey.?deal/i;

const get = (who: Owner, url: string) => asOwner(h, who, "GET", url);
const listed = async (who: Owner) => (await get(who, "/api/departments?includeArchived=true")).body.departments as any[];
const row = async (who: Owner, slug: string) => (await listed(who)).find((department) => department.slug === slug);

async function makeBoard(who: Owner, name: string): Promise<void> {
  const slug = (await asOwner(h, who, "POST", "/api/boards", { name })).body.department as string;
  await asOwner(h, who, "POST", "/api/work-items", { title: "a Todo", department: slug });
}

const today = new Date().toISOString().slice(0, 10);

/** The routes of the read inventory whose answer to `who` matches `secret`, each asked about the boards and Todos of this world. */
async function naming(who: Owner, secret: RegExp): Promise<string[]> {
  const all = (sql: string) => h.db.prepare(sql).pluck().all() as string[];
  const ids: Ids = {
    todos: all("SELECT id FROM work_items"), sessions: all("SELECT id FROM sessions"), messageOf: () => "m1", projects: [],
    departments: ["heron-merger", "osprey-deal", "kestrel-unit", "plover-cell"], comments: ["c"], decisions: ["d"], runs: ["r"],
    series: ["s"], changes: ["c"], blocks: ["b"], hookRuns: ["h"], sprints: [], accounts: [a.id, b.id], memories: all("SELECT id FROM memory_entries"),
  };
  const paths = readRoutes().filter((route) => !route.startsWith("/api/member/") && !route.startsWith("/api/logs")).flatMap((route) => pathsOf(route, ids));
  paths.push("/api/people", `/api/people/${mel.userId}`, `/api/people/${a.id}`, `/api/people/${b.id}`, "/api/people/invites",
    "/api/org/employees/kes", "/api/org/employees/plo", "/api/search/work-items?text=quokka", "/api/search/global?q=quokka",
    `/api/usage/analytics?from=${today}&to=${today}&tz=UTC`, `/api/calendar/operator-account/closing?accountId=${b.id}`);
  const replies = await Promise.all(paths.map(async (url) => ({ url, reply: await get(who, url) })));
  return replies.filter(({ reply }) => secret.test(reply.text)).map(({ url, reply }) => `${reply.status} ${url}`);
}

beforeAll(async () => {
  h = await startWorld();
  // With memory off its routes answer 404 to everybody, and the sweep below would learn nothing of them.
  h.context.config.memory = { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:1", apiKey: "test-key" } };
  a = await makeOwner(h, "a@example.test");
  expect((await confirm(h, a)).status).toBe(200);
  b = await makeOwner(h, "b@example.test");
  mel = await h.join("mel@example.test", "viewer", "ops", "Mel Member");
  const org = path.join(h.home, "org", "kestrel-unit");
  fs.mkdirSync(org, { recursive: true });
  // Reports across departments, so the roster's warnings spell its department out.
  fs.writeFileSync(path.join(org, "kes.yaml"), "name: kes\ndisplayName: Kes\ndepartment: kestrel-unit\nrank: employee\nreportsTo: alice\nengine: claude\nmodel: sonnet\npersona: test agent\n");
  const cell = path.join(h.home, "org", "plover-cell");
  fs.mkdirSync(cell, { recursive: true });
  fs.writeFileSync(path.join(cell, "department.yaml"), "scope: scoped\n");
  fs.writeFileSync(path.join(cell, "plo.yaml"), "name: plo\ndisplayName: Plo\ndepartment: plover-cell\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n");
  const { refreshOrg } = await import("../../gateway/org-registry.js");
  refreshOrg(h.context.getConfig());
  const { createSession } = await import("../../sessions/registry.js");
  createSession({ engine: "claude", source: "web", sourceRef: "web:kes", employee: "kes" } as never);
  // A department is on the listing from its first Todo.
  await asOwner(h, a, "POST", "/api/work-items", { title: "a Todo", department: "kestrel-unit" });
  await makeBoard(a, "Heron Merger");
  expect((await asOwner(h, a, "PATCH", "/api/departments/plover-cell", { private: true })).status).toBe(200);
  await makeBoard(b, "Osprey Deal");
  for (const [who, board] of [[a, "heron-merger"], [a, "plover-cell"], [b, "osprey-deal"]] as const) {
    const saved = await asOwner(h, who, "POST", "/api/memory/entries", { text: "a note", store: `board:${board}` });
    expect(saved.status, saved.text).toBe(201);
  }
  // A sub-task moved off the board onto an open one keeps the department it was made in.
  const todo = async (body: Record<string, unknown>) => (await asOwner(h, a, "POST", "/api/work-items", body)).body.workItem.id as string;
  const root = await todo({ title: "Root", department: "heron-merger" });
  movedOff = await todo({ title: "Quokka survey", department: "heron-merger", parentId: root });
  openRoot = await todo({ title: "Open root", department: "ops" });
  expect((await asOwner(h, a, "PUT", `/api/work-items/${movedOff}/parent`, { parentId: openRoot, confirm: true })).status).toBe(200);
  // One moved whole, from a scoped private board to another private one and then onto an open one, while an agent works on it.
  movedRoot = await todo({ title: "Numbat survey", department: "plover-cell" });
  createSession({ engine: "claude", source: "web", sourceRef: "web:plo", employee: "plo", workItemId: movedRoot } as never);
  h.db.prepare("UPDATE sessions SET work_item_id = ?, scope_department = 'plover-cell' WHERE employee = 'plo'").run(movedRoot);
  for (const department of ["heron-merger", "ops"]) {
    const moved = await asOwner(h, a, "POST", `/api/work-items/${movedRoot}/department`, { department, confirm: true });
    expect([moved.status, moved.text]).toEqual([200, expect.stringContaining(department)]);
  }
  openBefore = await listed(b);
}, 60_000);
afterAll(async () => { await h.close(); });

describe("an open department that is made private", () => {
  it("is every owner's on both routes while it is open", async () => {
    for (const who of [a, b]) {
      expect(await row(who, "kestrel-unit")).toMatchObject({ todoCount: 1, members: ["kes"] });
      expect((await get(who, "/api/org")).body.departments).toContain("kestrel-unit");
      expect((await get(who, "/api/departments/kestrel-unit")).status).toBe(200);
    }
  });

  it("then leaves both routes for the owner who is not on it, and only for them", async () => {
    const before = (await get(a, "/api/departments/kestrel-unit")).body.department;
    expect((await asOwner(h, a, "PATCH", "/api/departments/kestrel-unit", { private: true })).status).toBe(200);
    expect((await get(a, "/api/departments/kestrel-unit")).body.department).toEqual({ ...before, private: true });
    expect(await row(a, "kestrel-unit")).toMatchObject({ private: true, owned: true, todoCount: 1 });
    expect(await row(a, "heron-merger")).toMatchObject({ displayName: "Heron Merger", private: true, owned: true, todoCount: 3 });
    for (const slug of ["kestrel-unit", "heron-merger"]) {
      const refused = await get(b, `/api/departments/${slug}`);
      const unknown = await get(b, "/api/departments/no-such-department");
      expect([refused.status, refused.text], slug).toEqual([404, unknown.text]);
    }
    for (const url of ["/api/departments", "/api/departments?includeArchived=true"]) expect((await get(b, url)).text).not.toMatch(A_BOARDS);
  });

  it("leaves every ordinary department as it was", async () => {
    const ordinary = (rows: any[]) => rows.filter((department) => ["ops", "design"].includes(department.slug));
    expect(ordinary(await listed(b))).toEqual(ordinary(openBefore));
    expect(ordinary(openBefore)).toHaveLength(2);
  });
});

describe("a private board, to the owner who is not on it", () => {
  const share = (who: Owner, slug: string, email: string) => asOwner(h, who, "POST", `/api/boards/${slug}/invites`, { email, role: "viewer" });
  const boardsOfMel = async (who: Owner) =>
    ((await get(who, "/api/people")).body.people.find((person: any) => person.id === mel.userId).boards as any[]).map((grant) => grant.department).sort();

  it("is shared by the owner whose it is, whoever the operator is, and by nobody else", async () => {
    for (const [mine, slug, other] of [[a, "heron-merger", b], [b, "osprey-deal", a]] as const) {
      expect((await share(mine, slug, mel.email)).status, slug).toBe(200);
      expect((await share(mine, slug, `new-${slug}@example.test`)).status, slug).toBe(200);
      expect((await get(mine, `/api/boards/${slug}/members`)).body.members.map((member: any) => member.userId)).toContain(mel.userId);
      expect((await share(other, slug, "x@example.test")).status, slug).toBe(404);
      expect((await get(other, `/api/boards/${slug}/members`)).status, slug).toBe(404);
    }
  });

  it("is not among a person's boards or the open invites", async () => {
    expect(await boardsOfMel(a)).toEqual(["heron-merger", "ops"]);
    expect(await boardsOfMel(b)).toEqual(["ops", "osprey-deal"]);
    const invitedTo = async (who: Owner) => (await get(who, "/api/people/invites")).body.invites.map((invite: any) => invite.department);
    expect([await invitedTo(a), await invitedTo(b)]).toEqual([["heron-merger"], ["osprey-deal"]]);
    const patched = await asOwner(h, b, "PATCH", `/api/people/${mel.userId}`, { displayName: "Mel Member" });
    expect([patched.status, A_BOARDS.test(patched.text)]).toEqual([200, false]);
  });

  it("answers as unknown on every route that changes it, and is not changed", async () => {
    const before = (await get(a, "/api/departments/heron-merger")).body;
    const replies = [
      await asOwner(h, b, "PATCH", "/api/departments/heron-merger", { displayName: "Taken" }),
      await asOwner(h, b, "PATCH", "/api/departments/heron-merger", { private: false, confirm: true }),
      await asOwner(h, b, "POST", "/api/departments/heron-merger/archive", { confirm: true }),
      await asOwner(h, b, "POST", "/api/departments/heron-merger/unarchive", {}),
      await asOwner(h, b, "GET", "/api/boards/heron-merger/employees"),
      await asOwner(h, b, "PUT", "/api/boards/heron-merger/employees/alice"),
      await asOwner(h, b, "DELETE", "/api/boards/heron-merger/employees/alice"),
    ];
    expect(replies.map((reply) => reply.status)).toEqual(replies.map(() => 404));
    expect((await get(a, "/api/departments/heron-merger")).body).toEqual(before);
  });

  it("answers those routes word for word as a board that does not exist", async () => {
    for (const [method, route, body] of [
      ["GET", "/api/departments/:slug"], ["PATCH", "/api/departments/:slug", { displayName: "x" }], ["POST", "/api/departments/:slug/archive", { confirm: true }],
      ["GET", "/api/boards/:slug/members"], ["POST", "/api/boards/:slug/invites", { email: "x@example.test", role: "viewer" }],
      ["GET", "/api/boards/:slug/employees"], ["PUT", "/api/boards/:slug/employees/alice"], ["DELETE", "/api/boards/:slug/employees/alice"],
    ] as const) {
      const [hidden, missing] = [await asOwner(h, b, method, route.replace(":slug", "heron-merger"), body), await asOwner(h, b, method, route.replace(":slug", "no-such-board"), body)];
      expect([hidden.status, hidden.text], `${method} ${route}`).toEqual([missing.status, missing.text]);
    }
  });

  it("is named on no route that serves a read, in either direction", async () => {
    expect(await naming(b, A_BOARDS)).toEqual([]);
    expect(await naming(a, B_BOARDS)).toEqual([]);
    // The sweep does see a board where it is served: its own owner is told of it on the routes above.
    expect(await naming(a, A_BOARDS)).toEqual(expect.arrayContaining([
      "200 /api/departments", "200 /api/departments/heron-merger", "200 /api/org", "200 /api/org/employees/kes", "200 /api/people", "200 /api/people/invites",
      `200 /api/work-items/${movedOff}`, `200 /api/usage/analytics?from=${today}&to=${today}&tz=UTC`,
      "200 /api/memory/entries", "200 /api/memory/stores", "200 /api/memory/activity",
    ]));
  }, 30_000);

  it("is named by the configuration alone where that names it", async () => {
    const config = path.join(h.home, "config.yaml");
    fs.writeFileSync(config, "gateway:\n  port: 7999\n  todoDepartments:\n    allowed: [ops, heron-merger]\nengines:\n  default: claude\n  claude:\n    bin: claude\n    model: sonnet\n");
    h.context.config.hooks = [{ name: "tell", event: "todo.status_changed", match: { department: "heron-merger" }, action: { spawn: { employee: "alice", prompt: "go" } } }];
    try {
      expect((await naming(b, A_BOARDS)).sort()).toEqual(["200 /api/config", "200 /api/hooks"]);
    } finally {
      delete h.context.config.hooks;
      fs.rmSync(config, { force: true });
    }
  }, 30_000);
});

describe("another owner's personal board", () => {
  it("is on the list of what confirming their account closes for them alone", async () => {
    const personal = async (who: Owner) => (await get(who, "/api/boards/personal")).body.department as string;
    const [mine, theirs] = [await personal(a), await personal(b)];
    const closes = async (who: Owner) => {
      const reply = await get(who, `/api/calendar/operator-account/closing?accountId=${b.id}`);
      return [reply.status, (reply.body.boards as any[]).filter((board) => board.kind === "personal").map((board) => board.department)];
    };
    expect(await closes(b)).toEqual([200, [theirs]]);
    expect(await closes(a)).toEqual([200, [mine]]);
  });
});

describe("a sub-task moved off a private board onto an open one", () => {
  it("is read by everybody, with the board it came from told only to who is on it", async () => {
    const page = async (who: Owner) => get(who, `/api/work-items/${movedOff}`);
    expect((await page(a)).body.workItem.department).toBe("heron-merger");
    expect((await page(b)).body.workItem).toMatchObject({ title: "Quokka survey", department: null });
    for (const url of [`/api/work-items/${movedOff}`, `/api/work-items/${openRoot}/tree`, `/api/work-items?rootDepartment=ops`, "/api/search/work-items?text=quokka", "/api/search/global?q=quokka"]) {
      const reply = await get(b, url);
      expect([reply.status, reply.text.includes("Quokka survey"), A_BOARDS.test(reply.text)], url).toEqual([200, true, false]);
    }
    const written = await asOwner(h, b, "POST", `/api/work-items/${movedOff}/status`, { status: "executing" });
    expect([written.status, A_BOARDS.test(written.text)]).toEqual([200, false]);
  });
});

describe("a Todo moved off a private board onto an open one", () => {
  it("is read by everybody, with the boards in its log told only to who is on them", async () => {
    const log = async (who: Owner) => {
      const reply = await get(who, `/api/work-items/${movedRoot}`);
      const details = (reply.body.events as any[]).map((event) => event.detail ?? {});
      return {
        status: reply.status,
        named: A_BOARDS.test(reply.text),
        moves: details.filter((detail) => "departmentBefore" in detail).map((detail) => [detail.departmentBefore, detail.department]),
        left: details.filter((detail) => detail.reason === "left-department").map((detail) => [detail.department, detail.movedTo]),
      };
    };
    expect(await log(a)).toEqual({ status: 200, named: true, moves: [["plover-cell", "heron-merger"], ["heron-merger", "ops"]], left: [["plover-cell", "heron-merger"]] });
    expect(await log(b)).toEqual({ status: 200, named: false, moves: [[null, null], [null, "ops"]], left: [[null, null]] });
  });
});

describe("a private board another instance owner is on without owning it", () => {
  let slug: string;
  let invite: string;
  const members = async () => (await get(a, `/api/boards/${slug}/members`)).body.members.map((member: any) => [member.userId, member.role]).sort();

  beforeAll(async () => {
    slug = (await asOwner(h, a, "POST", "/api/boards", { name: "Curlew Pact" })).body.department;
    const add = (email: string, role: string) => asOwner(h, a, "POST", `/api/boards/${slug}/invites`, { email, role });
    await add(b.email, "viewer");
    await add(mel.email, "viewer");
    invite = (await add("later@example.test", "viewer")).body.invite.id;
  });

  it("is read by them, and who is on it is not theirs to change", async () => {
    const before = await members();
    expect(before).toContainEqual([b.id, "viewer"]);
    expect((await get(b, `/api/boards/${slug}/members`)).status).toBe(200);
    const refused = [
      await asOwner(h, b, "PATCH", `/api/boards/${slug}/members/${b.id}`, { role: "owner" }),
      await asOwner(h, b, "DELETE", `/api/boards/${slug}/members/${a.id}`),
      await asOwner(h, b, "DELETE", `/api/boards/${slug}/members/${mel.userId}`),
      await asOwner(h, b, "POST", `/api/boards/${slug}/invites`, { email: b.email, role: "owner" }),
      await asOwner(h, b, "DELETE", `/api/boards/${slug}/invites/${invite}`),
    ];
    expect(refused.map((reply) => [reply.status, reply.body.code])).toEqual(refused.map(() => [403, "not_board_owner"]));
    expect((await asOwner(h, b, "DELETE", `/api/people/invites/${invite}`)).status).toBe(404);
    expect((await asOwner(h, b, "PATCH", "/api/org/employees/alice", { department: slug })).body.code).toBe("private_board");
    expect(await members()).toEqual(before);
    expect((await get(a, `/api/boards/${slug}/members`)).body.invites.map((open: any) => open.id)).toEqual([invite]);
  });

  it("is not taken over by the operator either, on a board another owner made", async () => {
    const theirs = (await asOwner(h, b, "POST", "/api/boards", { name: "Dunlin Fund" })).body.department as string;
    await asOwner(h, b, "POST", `/api/boards/${theirs}/invites`, { email: a.email, role: "viewer" });
    const promoted = await asOwner(h, a, "PATCH", `/api/boards/${theirs}/members/${a.id}`, { role: "owner" });
    const removed = await asOwner(h, a, "DELETE", `/api/boards/${theirs}/members/${b.id}`);
    expect([promoted.status, removed.status]).toEqual([403, 403]);
    const roles = (await get(b, `/api/boards/${theirs}/members`)).body.members.map((member: any) => [member.userId, member.role]);
    expect(roles.sort()).toEqual([[a.id, "viewer"], [b.id, "owner"]].sort());
  });

  it("is not renamed, archived or opened by them", async () => {
    const before = (await get(a, `/api/departments/${slug}`)).body;
    const refused = [
      await asOwner(h, b, "PATCH", `/api/departments/${slug}`, { displayName: "Taken" }),
      await asOwner(h, b, "PATCH", `/api/departments/${slug}`, { private: false, confirm: true }),
      await asOwner(h, b, "POST", `/api/departments/${slug}/archive`, { confirm: true }),
      await asOwner(h, b, "POST", `/api/departments/${slug}/unarchive`, {}),
    ];
    expect(refused.map((reply) => [reply.status, reply.body.code])).toEqual(refused.map(() => [403, "not_board_owner"]));
    expect((await get(a, `/api/departments/${slug}`)).body).toEqual(before);
  });

  it("is theirs to change once its owner makes them one", async () => {
    expect((await asOwner(h, a, "PATCH", `/api/boards/${slug}/members/${b.id}`, { role: "owner" })).status).toBe(200);
    expect((await asOwner(h, b, "DELETE", `/api/boards/${slug}/members/${mel.userId}`)).status).toBe(200);
  });
});

describe("an agent of a department that is a private board", () => {
  const agent = async (who: Owner) => (await get(who, "/api/org")).body.employees.find((employee: any) => employee.name === "kes");
  const move = (who: Owner, name: string, department: string) => asOwner(h, who, "PATCH", `/api/org/employees/${name}`, { department });

  it("stays in the roster, with its department told only to who is on the board", async () => {
    expect([(await agent(a)).department, (await agent(b)).department]).toEqual(["kestrel-unit", ""]);
    const warnings = async (who: Owner) => (await get(who, "/api/org")).body.hierarchy.warnings.map((warning: any) => warning.employee);
    expect([await warnings(a), await warnings(b)]).toEqual([["kes"], []]);
  });

  it("is not moved off the board, nor another onto it, by the owner who is not on it", async () => {
    for (const [name, to] of [["kes", "ops"], ["alice", "kestrel-unit"], ["alice", "kestrel-unit "], ["alice", "\tkestrel-unit"]] as const) {
      const refused = await move(b, name, to);
      expect([refused.status, refused.body.code, A_BOARDS.test(refused.text)], name).toEqual([409, "private_board", false]);
    }
    expect((await get(a, "/api/org/employees/alice")).body.department).toBe("ops");
    const renamed = await asOwner(h, b, "PATCH", "/api/org/employees/kes", { displayName: "Kes" });
    expect([renamed.status, renamed.body.employee.department]).toEqual([200, ""]);
    expect((await agent(a)).department).toBe("kestrel-unit");
  });

  it("is refused a change its scoped department does not allow without that department being named", async () => {
    const change = (who: Owner) => asOwner(h, who, "PATCH", "/api/org/employees/plo", { engine: "pi" });
    const [told, untold] = [await change(a), await change(b)];
    expect([told.status, told.text.includes("plover-cell")], told.text).toEqual([409, true]);
    expect([untold.status, A_BOARDS.test(untold.text)]).toEqual([409, false]);
  });

  it("is refused work outside its scoped department without that department being named", async () => {
    const asks = (who: Owner): Array<Promise<{ status: number; text: string }>> => [
      asOwner(h, who, "POST", "/api/cron", { id: "sweep", name: "sweep", schedule: "0 9 * * *", prompt: "go", employee: "plo" }),
      asOwner(h, who, "POST", `/api/work-items/${openRoot}/assign`, { assignee: "plo" }),
      asOwner(h, who, "POST", "/api/delegations", { workItemId: openRoot, employee: "plo", task: "go" }),
    ];
    const [told, untold] = [await Promise.all(asks(a)), await Promise.all(asks(b))];
    expect(told.map((reply) => [reply.status, reply.text.includes("plover-cell")])).toEqual([[400, true], [409, true], [409, true]]);
    expect(untold.map((reply) => [reply.status, reply.text.includes("a private department"), A_BOARDS.test(reply.text)]))
      .toEqual([[400, true, false], [409, true, false], [409, true, false]]);
  });

  it("is in the roster of a chat's prompt with its department only where the chat is told of the board", async () => {
    const { buildContext } = await import("../../sessions/context.js");
    const { createSession } = await import("../../sessions/registry.js");
    const { orgRegistry } = await import("../../gateway/org-registry.js");
    const { resolveOrgHierarchy } = await import("../../gateway/org-hierarchy.js");
    const roster = orgRegistry(h.context.getConfig());
    const promptOf = (employee: string | undefined, attached: boolean) => {
      const id = createSession({ engine: "claude", source: "web", sourceRef: `web:prompt-${employee}-${attached}`, ...(employee ? { employee } : {}) } as never).id;
      return buildContext({ source: "web", channel: "c", user: "u", sessionId: id, employee: employee ? roster.get(employee) : undefined, hierarchy: resolveOrgHierarchy(roster), hundredfoldMcpAttached: attached } as never);
    };
    for (const attached of [true, false]) {
      expect(promptOf("kes", attached)).toContain("kestrel-unit");
      const alices = promptOf("alice", attached);
      expect([alices.includes("kes"), A_BOARDS.test(alices)], String(attached)).toEqual([true, false]);
    }
    const nobodys = promptOf(undefined, false);
    expect([nobodys.includes("**Kes**"), A_BOARDS.test(nobodys)]).toEqual([true, false]);
  });
});

describe("with nobody confirmed as the operator", () => {
  it("every owner stands for the operator, and is told of the operator's boards as before", async () => {
    const choice = h.db.prepare("SELECT * FROM calendar_operator_account").all() as Array<Record<string, unknown>>;
    h.db.prepare("DELETE FROM calendar_operator_account").run();
    try {
      expect(await row(b, "heron-merger")).toMatchObject({ displayName: "Heron Merger" });
    } finally {
      for (const saved of choice) {
        const columns = Object.keys(saved);
        h.db.prepare(`INSERT INTO calendar_operator_account (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(saved));
      }
    }
    expect(await row(b, "heron-merger")).toBeUndefined();
  });
});
