/** What the page says about people and refused requests, and whose sign-in it believes. */
import http from "node:http";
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

describe("a store a person may not have", () => {
  it("is filed alike whether it is private or no store at all, however long its name", async () => {
    await hide("vault");
    const long = "s".repeat(9000);
    for (const name of ["vault", "board:vault", "nowhere", "board:no-such", "a b/../c", long]) {
      for (const [who, ask] of [["owner", asOlga], ["member", asMember(w, pat)]] as const) {
        const read = await ask("GET", `/api/memory/activity?store=${encodeURIComponent(name)}`);
        const write = await ask("POST", "/api/memory/entries", { store: name, text: "x" });
        expect([who, name.slice(0, 20), read.status, write.status]).toEqual([who, name.slice(0, 20), 403, 403]);
      }
    }
    const lines = await refusals(asOlga);
    expect(lines).toHaveLength(24);
    expect(new Set(lines.map((line) => `${line.store} ${line.target}`))).toEqual(new Set(["company another store"]));
    expect(JSON.stringify(lines)).not.toMatch(/vault|nowhere|no-such|sssss/);
    const stored = w.h.db.prepare("SELECT max(length(store)), max(length(target)) FROM memory_activity").raw().get() as number[];
    expect(stored).toEqual(["company".length, 128]);
  });

  it("is still filed under the store named when that one is there and open", async () => {
    expect((await asMember(w, pat)("POST", "/api/memory/entries", { store: "platform", text: "x" })).status).toBe(403);
    expect(await refusals(asOlga)).toMatchObject([{ store: "board:platform", target: "board:platform" }]);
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
