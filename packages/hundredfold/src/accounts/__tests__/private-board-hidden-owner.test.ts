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

const A_BOARDS = /heron.?merger|kestrel.?unit/i;
const B_BOARDS = /osprey.?deal/i;

const get = (who: Owner, url: string) => asOwner(h, who, "GET", url);
const listed = async (who: Owner) => (await get(who, "/api/departments?includeArchived=true")).body.departments as any[];
const row = async (who: Owner, slug: string) => (await listed(who)).find((department) => department.slug === slug);

async function makeBoard(who: Owner, name: string): Promise<void> {
  const slug = (await asOwner(h, who, "POST", "/api/boards", { name })).body.department as string;
  await asOwner(h, who, "POST", "/api/work-items", { title: "a Todo", department: slug });
}

beforeAll(async () => {
  h = await startWorld();
  a = await makeOwner(h, "a@example.test");
  expect((await confirm(h, a)).status).toBe(200);
  b = await makeOwner(h, "b@example.test");
  mel = await h.join("mel@example.test", "viewer", "ops", "Mel Member");
  const org = path.join(h.home, "org", "kestrel-unit");
  fs.mkdirSync(org, { recursive: true });
  // Reports across departments, so the roster's warnings spell its department out.
  fs.writeFileSync(path.join(org, "kes.yaml"), "name: kes\ndisplayName: Kes\ndepartment: kestrel-unit\nrank: employee\nreportsTo: alice\nengine: claude\nmodel: sonnet\npersona: test agent\n");
  const { refreshOrg } = await import("../../gateway/org-registry.js");
  refreshOrg(h.context.getConfig());
  const { createSession } = await import("../../sessions/registry.js");
  createSession({ engine: "claude", source: "web", sourceRef: "web:kes", employee: "kes" } as never);
  // A department is on the listing from its first Todo.
  await asOwner(h, a, "POST", "/api/work-items", { title: "a Todo", department: "kestrel-unit" });
  openBefore = await listed(b);
  await makeBoard(a, "Heron Merger");
  await makeBoard(b, "Osprey Deal");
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
    expect(await row(a, "heron-merger")).toMatchObject({ displayName: "Heron Merger", private: true, owned: true, todoCount: 1 });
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

  it("is named on no route that serves a read, in either direction", async () => {
    const ids: Ids = {
      todos: h.db.prepare("SELECT id FROM work_items").pluck().all() as string[], sessions: h.db.prepare("SELECT id FROM sessions").pluck().all() as string[],
      messageOf: () => "m1", projects: [], departments: ["heron-merger", "osprey-deal", "kestrel-unit"], comments: ["c"], decisions: ["d"], runs: ["r"],
      series: ["s"], changes: ["c"], blocks: ["b"], hookRuns: ["h"], sprints: [], accounts: [a.id, b.id],
    };
    const today = new Date().toISOString().slice(0, 10);
    const paths = readRoutes().filter((route) => !route.startsWith("/api/member/") && !route.startsWith("/api/logs")).flatMap((route) => pathsOf(route, ids));
    paths.push("/api/people", `/api/people/${mel.userId}`, `/api/people/${a.id}`, `/api/people/${b.id}`, "/api/people/invites", "/api/org/employees/kes",
      `/api/usage/analytics?from=${today}&to=${today}&tz=UTC`, `/api/calendar/operator-account/closing?accountId=${b.id}`);
    const naming = async (who: Owner, secret: RegExp) => {
      const replies = await Promise.all(paths.map(async (url) => ({ url, reply: await get(who, url) })));
      return replies.filter(({ reply }) => secret.test(reply.text)).map(({ url, reply }) => `${reply.status} ${url}`);
    };
    expect(await naming(b, A_BOARDS)).toEqual([]);
    expect(await naming(a, B_BOARDS)).toEqual([]);
    // The sweep does see a board where it is served: its own owner is told of it on the routes above.
    expect(await naming(a, A_BOARDS)).toEqual(expect.arrayContaining([
      "200 /api/departments", "200 /api/departments/heron-merger", "200 /api/org", "200 /api/org/employees/kes", "200 /api/people", "200 /api/people/invites",
      `200 /api/usage/analytics?from=${today}&to=${today}&tz=UTC`,
    ]));
  }, 30_000);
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
    for (const [name, to] of [["kes", "ops"], ["alice", "kestrel-unit"]] as const) {
      const refused = await move(b, name, to);
      expect([refused.status, refused.body.code, A_BOARDS.test(refused.text)], name).toEqual([409, "private_board", false]);
    }
    const renamed = await asOwner(h, b, "PATCH", "/api/org/employees/kes", { displayName: "Kes" });
    expect([renamed.status, renamed.body.employee.department]).toEqual([200, ""]);
    expect((await agent(a)).department).toBe("kestrel-unit");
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
