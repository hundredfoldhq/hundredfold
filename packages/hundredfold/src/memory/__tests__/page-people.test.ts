/** What the page says about people and refused requests, and whose sign-in it believes. */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Member } from "../../accounts/__tests__/board-harness.js";
import type { Owner } from "../../accounts/__tests__/operator-world.js";
import type { MemoryWorld } from "./api-world.js";
import { asMember, pageWorld, type Ask, type PageWorld } from "./page-world.js";

let w: MemoryWorld;
let p: PageWorld;
/** A viewer on support. */
let pat: Member;
/** A collaborator on support, so a person pat may be told of. */
let kit: Member;
/** A collaborator on platform only, so a stranger to them both. */
let zed: Member;
/** Another owner, on none of their boards. */
let olga: Owner;
let asOlga: Ask;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = pageWorld(w);
  const owners = await import("../../accounts/__tests__/operator-world.js");
  await owners.confirm(w.h, w.op);
  olga = await owners.makeOwner(w.h, "olga@example.test");
  asOlga = (method, url, body) => owners.asOwner(w.h, olga, method, url, body);
  pat = await w.h.join("pat@example.test", "viewer", "support", "Pat");
  kit = await w.h.join("kit@example.test", "collaborator", "support", "Kit");
  zed = await w.h.join("zed@example.test", "collaborator", "platform", "Zed Stranger");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const hide = async (department: string) => (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department, { personalOwner: "user:somebody" });
const refusals = async (ask: Ask) => (await ask("GET", "/api/memory/activity?action=refused")).body.activity as Array<{ store: string; target: string | null; actor: { id: string | null; name: string } }>;

type Line = Record<string, unknown> & { id: string; at: string };
/** What a line says, apart from which line it is and when it was written. */
const said = ({ id: _id, at: _at, ...rest }: Line) => rest;
const refused = async (ask: Ask, query = "") => (await ask("GET", `/api/memory/activity?action=refused&limit=200${query}`)).body.activity as Line[];
const NOWHERE = "mem_000000000000";

type Request = (what: string) => [string, string, unknown?];
/** Every route that takes a store's name. */
const BY_NAME: Request[] = [
  (name) => ["GET", `/api/memory/entries?store=${name}`],
  (name) => ["GET", `/api/memory/activity?store=${name}`],
  (name) => ["POST", "/api/memory/entries", { store: name, text: "x" }],
];
/** And those a board member does not have. */
const OWNERS_ONLY: Request[] = [
  (name) => ["POST", "/api/memory/recall", { query: "x", store: name }],
  (name) => ["POST", "/api/memory/adopt", { store: name, namespace: "a-bank", entries: [] }],
  (name) => ["POST", "/api/memory/reindex", { store: name }],
];
/** Every route that takes an entry's id. */
const BY_ID: Request[] = [
  (id) => ["GET", `/api/memory/entries/${id}`],
  (id) => ["PATCH", `/api/memory/entries/${id}`, { text: "x", version: 1 }],
  (id) => ["POST", `/api/memory/entries/${id}/archive`, { version: 1 }],
  (id) => ["POST", `/api/memory/entries/${id}/restore`, { version: 1 }],
  (id) => ["PUT", `/api/memory/entries/${id}/pin`, { pinned: true }],
  (id) => ["POST", `/api/memory/entries/${id}/move`, { store: "support", version: 1 }],
  (id) => ["DELETE", `/api/memory/entries/${id}`, { version: 1, confirm: true }],
];

describe("a store a person may not have", () => {
  it.each(["an owner", "a member"])("leaves the same line whether it is closed or made up, by name and by id (%s)", async (who) => {
    const closed = await p.add("board:vault", "kept from view");
    const mine = await p.add("board:support", "to be moved");
    await hide("vault");
    const owner = who === "an owner";
    const ask = owner ? asOlga : asMember(w, kit);
    const byName: Request[] = [
      ...BY_NAME,
      (name) => ["POST", `/api/memory/entries/${mine}/move`, { store: name, version: 1 }],
      // The rest are no member's routes.
      ...(owner ? OWNERS_ONLY : []),
    ];
    const pairs = [...byName.map((request) => [request, "vault", "no-such"] as const), ...BY_ID.map((request) => [request, closed, NOWHERE] as const)];
    let count = 0;
    for (const [request, hidden, none] of pairs) {
      const first = await ask(...request(hidden));
      const second = await ask(...request(none));
      expect([second.status, second.body]).toEqual([first.status, first.body]);
      const lines = await refused(asOlga);
      expect(lines.length).toBe(count += 2);
      expect(said(lines[0]!)).toEqual(said(lines[1]!));
      expect(lines[0]).toMatchObject({ store: "company", target: "another store", entryId: null });
    }
    // Neither the name nor the id is kept, so no later change to who may read what brings one out.
    expect(w.h.db.prepare("SELECT DISTINCT store, target, entry_id FROM memory_activity WHERE action = 'refused'").raw().all())
      .toEqual([["company", "another store", null]]);

    const by = owner ? `user:${olga.id}` : `user:${kit.userId}`;
    for (const [query, length] of [["&store=company", count], [`&actor=${by}`, count], ["&store=support", 0], ["&actor=%40operator", 0]] as const) {
      expect([query, (await refused(asOlga, query)).length]).toEqual([query, length]);
    }
    expect((await asOlga("GET", "/api/memory/activity?action=write&store=company")).body.activity).toEqual([]);
    // The company's readers alone see them, whoever was refused.
    for (const member of [kit, pat]) expect(await refused(asMember(w, member))).toEqual([]);
  });

  it("leaves a session the same line for an entry in a closed store as for none, under its own store", async () => {
    const closed = await p.add("board:vault", "kept from view");
    await hide("vault");
    const { session } = await w.working("support-agent", "support");
    for (const id of [closed, NOWHERE]) expect((await w.as(session.id, "GET", `/api/memory/entries/${id}`)).status).toBe(404);
    const [first, second] = w.refusals();
    expect(second).toEqual(first);
    expect(first).toMatchObject({ store: "board:support", target: "another store", entry_id: null });
  });

  it("leaves a session the same line for a closed store's name as for one made up", async () => {
    await p.add("board:vault", "kept from view");
    await hide("vault");
    const { session } = await w.working("support-agent", "support");
    for (const store of ["board:vault", "no-such"]) {
      expect((await w.as(session.id, "POST", "/api/memory/recall", { query: "rota", store })).status).toBe(403);
      expect((await w.as(session.id, "POST", "/api/memory/entries", { text: "x", store })).status).toBe(403);
    }
    const lines = w.refusals();
    expect(lines.slice(2)).toEqual(lines.slice(0, 2));
    expect(lines.map((line) => [line.store, line.target, line.entry_id])).toEqual(Array(4).fill(["board:support", "another store", null]));
  });

  it("leaves a session with no memory the same line for any entry id, there or not", async () => {
    const kept = await p.add("board:vault", "kept from view");
    const open = await p.add("board:support", "in view");
    await hide("vault");
    const { session } = await w.working("support-agent", "support");
    const made = await w.as(session.id, "POST", "/api/work-items", { title: "for nobody", department: "walled" });
    const delegated = await w.as(session.id, "POST", "/api/delegations", { engine: "claude", workItemId: made.body.workItem.id, task: "do it" });
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", "walled", "department.yaml");
    const before = fs.readFileSync(file, "utf8");
    const { refreshOrg } = await import("../../gateway/org-registry.js");
    fs.writeFileSync(file, "name: walled\nscope: dedicated\n");
    refreshOrg(w.h.context.getConfig());
    try {
      for (const id of [kept, NOWHERE, open]) expect((await w.as(delegated.body.sessionId, "GET", `/api/memory/entries/${id}`)).status).toBe(403);
    } finally {
      fs.writeFileSync(file, before);
      refreshOrg(w.h.context.getConfig());
    }
    const [first, second, third] = w.refusals();
    expect([second, third]).toEqual([first, first]);
    expect(first).toMatchObject({ target: "another store", entry_id: null });
  });

  it("is never named in the line, however the name is put", async () => {
    await hide("vault");
    const long = "s".repeat(9000);
    for (const name of ["vault", "board:vault", "nowhere", "board:no-such", "a b/../c", long]) {
      const read = await asOlga("GET", `/api/memory/activity?store=${encodeURIComponent(name)}`);
      expect([name.slice(0, 20), read.status, read.body.error]).toEqual([name.slice(0, 20), 403, "That store is not available to you."]);
    }
    expect((await refused(asOlga)).map((line) => line.target)).toEqual(Array(6).fill("another store"));
  });

  it("is still filed under the store named when the one refused may read it", async () => {
    expect((await asMember(w, pat)("POST", "/api/memory/entries", { store: "support", text: "x" })).status).toBe(403);
    expect(await refusals(asOlga)).toMatchObject([{ store: "board:support", target: "board:support" }]);
  });
});

describe("what a board member is told of who", () => {
  it("names the people on their boards and the operator, and no stranger, in any answer or filter", async () => {
    const theirs = (await asOlga("POST", "/api/memory/entries", { store: "support", text: "by another owner" })).body.id as string;
    const operators = await p.add("board:support", "by the operator");
    const { session } = await w.working("support-agent", "support");
    const agents = await w.write(session.id, "by an agent");
    const imported = await p.add("board:support", "from a bank");
    p.set(imported, { writer_kind: "import", writer: "Someone Outside" });
    const kits = (await asMember(w, kit)("POST", "/api/memory/entries", { store: "support", text: "by kit" })).body.id as string;
    expect((await asMember(w, zed)("GET", "/api/memory/entries?store=support")).status).toBe(403);

    const ask = asMember(w, pat);
    const { entries } = (await ask("GET", "/api/memory/entries")).body as { entries: Array<{ id: string; writer: { kind: string; id: string; name: string } }> };
    const writer = (id: string) => entries.find((entry) => entry.id === id)!.writer;
    expect(writer(theirs)).toEqual({ kind: "person", id: "member", name: "A member" });
    expect(writer(operators)).toMatchObject({ id: "@operator", name: "Operator" });
    expect(writer(agents)).toMatchObject({ kind: "employee", id: "support-agent" });
    expect(writer(imported)).toEqual({ kind: "import", id: "agent", name: "agent" });
    expect(writer(kits)).toEqual({ kind: "person", id: `user:${kit.userId}`, name: "Kit" });

    const stale = await asMember(w, kit)("PATCH", `/api/memory/entries/${theirs}`, { text: "x", version: 9 });
    expect([stale.status, stale.body.current.writer.id]).toEqual([409, "member"]);
    const told = [await ask("GET", "/api/memory/entries"), await ask("GET", `/api/memory/entries/${theirs}`), await ask("GET", "/api/memory/activity"), stale];
    for (const reply of told) expect(reply.text).not.toMatch(new RegExp(`${olga.id}|${zed.userId}|Zed Stranger|olga|Someone Outside`));

    const listed = async (query: string) => ((await ask("GET", `/api/memory/entries?${query}`)).body.entries as Array<{ id: string }>).map((entry) => entry.id);
    for (const writerId of [`user:${olga.id}`, `user:${zed.userId}`, "Someone%20Outside", "agent", "member"]) expect([writerId, await listed(`writer=${writerId}`)]).toEqual([writerId, []]);
    expect(await listed("writer=%40operator")).toEqual([operators]);
    expect(await listed(`writer=user:${kit.userId}`)).toEqual([kits]);
    const acted = async (actor: string) => ((await ask("GET", `/api/memory/activity?actor=${actor}`)).body.activity as unknown[]).length;
    expect([await acted(`user:${olga.id}`), await acted(`user:${zed.userId}`)]).toEqual([0, 0]);
    expect([await acted("%40operator"), await acted(`user:${kit.userId}`)]).toEqual([2, 1]);

    // Asking by a stranger answers as asking by nobody at all, whatever else is asked.
    const filtered = ["/api/memory/entries?writer=", "/api/memory/entries?state=archived&writer=", "/api/memory/entries?q=kit&writer=", "/api/memory/activity?actor="];
    for (const path of filtered) {
      const nobody = await ask("GET", `${path}user:00000000-nobody`);
      for (const stranger of [`user:${olga.id}`, `user:${zed.userId}`]) {
        const theirs = await ask("GET", `${path}${stranger}`);
        expect([path, theirs.status, theirs.body]).toEqual([path, 200, nobody.body]);
      }
    }

    // An owner is told who each was, and may ask by it.
    const mine = (await asOlga("GET", `/api/memory/entries?writer=user:${olga.id}`)).body.entries;
    expect(mine).toMatchObject([{ id: theirs, writer: { id: `user:${olga.id}`, name: "olga" } }]);
    expect((await refusals(asOlga)).map((line) => line.actor.name)).toEqual(["Zed Stranger"]);
  });
});

describe("a member's project filter", () => {
  it("matches nothing for a project of a board they do not hold, by id or ref, though they are shown its Todo", async () => {
    const created = await w.h.as(kit, "POST", "/api/member/boards/support/todos", { title: "Kit's own request" });
    const todo = created.body.workItem.id as string;
    const moved = await w.h.operator("PATCH", `/api/work-items/${todo}`, { department: "walled", expectedVersion: created.body.workItem.version });
    expect(moved.status, moved.text).toBe(200);
    const elsewhere = await p.project("walled", "site", todo);
    const id = await p.add("board:support", "from a task that left");
    p.set(id, { todo_id: todo });
    const ask = asMember(w, kit);
    expect((await ask("GET", "/api/memory/entries")).body.entries).toMatchObject([{ id, todoId: todo, project: null }]);
    for (const project of [elsewhere.id, elsewhere.ref]) {
      expect((await ask("GET", `/api/memory/entries?project=${project}`)).body).toMatchObject({ entries: [], total: 0 });
    }
  });
});

describe("a member's sign-in that runs out while the body arrives", () => {
  it.each(["expires_at", "last_seen_at"])("writes nothing (%s)", async (column) => {
    const email = `${column.replaceAll("_", "")}@example.test`;
    const member = await w.h.join(email, "collaborator", "support", "Late");
    const path = "/api/member/memory/entries";
    const body = JSON.stringify({ store: "support", text: "late" });
    const reading = w.h.bodyReadStarted(path);
    const status = await new Promise<number>((resolve, reject) => {
      const headers = { cookie: member.cookie, "content-type": "application/json", "transfer-encoding": "chunked" };
      const request = http.request(new URL(w.h.baseUrl + path), { method: "POST", headers }, (reply) => {
        reply.resume();
        reply.on("end", () => resolve(reply.statusCode!));
      });
      request.on("error", reject);
      request.write(body.slice(0, 5));
      void reading.then(() => {
        w.h.db.prepare(`UPDATE user_sessions SET ${column} = '2020-01-01T00:00:00.000Z' WHERE id = ?`).run(member.sessionId);
        request.end(body.slice(5));
      }, reject);
    });
    expect(status).toBe(403);
    expect(w.h.db.prepare("SELECT count(*) FROM memory_entries").pluck().get()).toBe(0);
  });
});
