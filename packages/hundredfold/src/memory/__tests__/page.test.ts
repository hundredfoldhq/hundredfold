import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import { filtersShowNoMore, pageWorld, type Listed, type PageWorld } from "./page-world.js";

let w: MemoryWorld;
let p: PageWorld;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = pageWorld(w);
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const fixture = () => import("../../calendar/__tests__/private-boards-fixture.js");
const hide = async (department: string, opts?: { personalOwner?: string }) => (await fixture()).makePrivate(w.h.db, department, opts);
const ids = (entries: Listed[]) => entries.map((entry) => entry.id);
const list = (query = "") => w.person("GET", `/api/memory/entries?${query}`);
const AT = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/);

/** Entries `0..count-1`, each created a minute after the one before. */
async function series(count: number, store = "board:support") {
  const made: string[] = [];
  for (let index = 0; index < count; index += 1) {
    made.push(await p.add(store, `entry number ${index}`));
    p.set(made[index]!, { created_at: new Date(Date.UTC(2027, 0, 1, 0, index)).toISOString() });
  }
  return made;
}

describe("GET /entries", () => {
  it("answers the contract's fields, newest first, over every readable store", async () => {
    const [older, newer] = [await p.add("board:support", "older"), await p.add("company", "newer")];
    p.set(older, { created_at: "2020-01-01T00:00:00.000Z" });
    const reply = await list();
    expect([reply.status, Object.keys(reply.body).sort(), reply.body.total, reply.body.nextCursor, reply.body.degraded])
      .toEqual([200, ["degraded", "entries", "nextCursor", "total"], 2, null, false]);
    expect(ids(reply.body.entries)).toEqual([newer, older]);
    expect(reply.body.entries[1]).toEqual({
      id: older, store: "board:support", storeName: "Support", private: false, text: "older", kind: "fact",
      writer: { kind: "person", id: expect.any(String), name: expect.any(String) },
      sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false,
      createdAt: AT, updatedAt: AT, version: 1, strength: expect.any(Number), recallCount: 0, lastUsedAt: null,
      pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: false,
    });
  });

  it("filters by store, kind, writer, date, strength and state", async () => {
    const [a, b, c] = await series(3);
    const other = await p.add("company", "elsewhere");
    p.set(other, { created_at: "2026-06-01T00:00:00.000Z" });
    p.set(a!, { kind: "log", strength_at: new Date().toISOString(), strength_base: 0.2 });
    p.set(b!, { writer: "support-agent", writer_kind: "employee", pinned_at: "2027-01-02T00:00:00.000Z", pinned_by: "@operator" });
    p.set(c!, { archived_at: "2027-01-02T00:00:00.000Z", archived_reason: "person" });
    const found = async (query: string) => ids((await list(query)).body.entries);
    expect(await found("")).toEqual([b, a, other]);
    expect(await found("store=company")).toEqual([other]);
    expect(await found("store=company&store=support")).toEqual([b, a, other]);
    expect(await found("kind=log")).toEqual([a]);
    expect(await found("writer=support-agent")).toEqual([b]);
    expect(await found("from=2027-01-01")).toEqual([b, a]);
    expect(await found("to=2026-06-01")).toEqual([other]);
    expect(await found("from=2027-01-01T00:01:00.000Z&to=2027-01-01T00:01:00.000Z")).toEqual([b]);
    expect(await found("maxStrength=0.5&minStrength=0.1")).toEqual([a]);
    expect(await found("state=archived")).toEqual([c]);
    expect(await found("state=pinned")).toEqual([b]);
  });

  it("refuses a badly asked request", async () => {
    for (const query of ["limit=0", "limit=201", "kind=note", "from=soon", "minStrength=2", "state=gone", "sort=oldest", "sort=relevance", "cursor=abc", "q=x&cursor=abc"]) {
      const reply = await list(query);
      expect([query, reply.status, reply.body.code]).toEqual([query, 400, "bad_request"]);
    }
  });

  it("pages in either order while entries are added, archived and moved", async () => {
    for (const sort of ["newest", "strength"]) {
      w.reset();
      const made = await series(6);
      made.forEach((id, index) => p.set(id, { strength_at: new Date(Date.now() - (6 - index) * 86_400_000).toISOString() }));
      const first = (await list(`sort=${sort}&limit=2`)).body;
      expect([ids(first.entries), first.total]).toEqual([[made[5], made[4]], 6]);
      const added = await p.add("board:support", "added between pages");
      p.set(added, { created_at: "2027-02-01T00:00:00.000Z" });
      await w.person("POST", `/api/memory/entries/${made[3]}/archive`, { version: 1 });
      await w.person("POST", `/api/memory/entries/${made[2]}/move`, { store: "company", version: 1 });
      const rest = await p.all(w.person, `sort=${sort}&limit=2&cursor=${first.nextCursor}`);
      expect([sort, ids(rest.entries), rest.total]).toEqual([sort, [made[2], made[1], made[0]], 6]);
      expect(ids(rest.entries)).not.toContain(added);
    }
  });

  it("keeps the cursor to what the viewer was shown", async () => {
    await series(3);
    const { nextCursor, entries } = (await list("limit=2")).body;
    const [sort, , key, id] = JSON.parse(Buffer.from(nextCursor, "base64url").toString("utf8"));
    expect([sort, key, id]).toEqual(["newest", "2027-01-01T00:01:00.000Z", entries[1].id]);
    expect((await list(`sort=strength&cursor=${nextCursor}`)).status).toBe(400);
  });

  it("refuses a store the viewer may not read, in the same words whether it exists", async () => {
    await p.add("board:vault", "hidden");
    await hide("vault");
    const answers = await Promise.all(["store=board:vault", "store=vault", "store=board:no-such", "store=personal"].map((query) => list(query)));
    for (const reply of answers) expect([reply.status, reply.body]).toEqual([403, { error: "That store is not available to you.", code: "store_not_available" }]);
  });

  it("is for people, not sessions", async () => {
    const { session } = await w.working("support-agent", "support");
    for (const url of ["/api/memory/entries", "/api/memory/stores", "/api/memory/activity"]) {
      const reply = await w.as(session.id, "GET", url);
      expect([url, reply.status, reply.body.code]).toEqual([url, 403, "not_allowed"]);
    }
    expect((await w.bare("GET", "/api/memory/entries")).body.code).toBe("identify_session");
  });
});

describe("provenance filters and totals", () => {
  it("match only what the viewer is shown, for the operator", async () => {
    const open = await w.working("support-agent", "support");
    const elsewhere = await w.working("platform-agent", "platform");
    const closed = w.todo("vault");
    const hidden = await w.working("vault-agent", "vault");
    await hide("vault", { personalOwner: "user:somebody" });
    const shown = await w.write(open.session.id, "from an open Todo");
    const second = await w.write(open.session.id, "another from it");
    const other = await w.write(elsewhere.session.id, "from another board");
    // Entries of open stores whose Todo, session or project the operator may not read, or that are gone.
    const unreadable = await p.add("company", "came from a board that is closed to the operator");
    p.set(unreadable, { todo_id: closed, session_id: hidden.session.id });
    const gone = await p.add("company", "came from a Todo since deleted");
    p.set(gone, { todo_id: "SUP-999", session_id: "no-such-session" });
    const website = await p.project("support", "website", open.todo);
    const secret = await p.project("vault", "secret", closed, hidden.todo);

    const every = await filtersShowNoMore(p, w.person, {
      todos: [open.todo, elsewhere.todo, closed, "SUP-999", "nonsense"],
      sessions: [open.session.id, elsewhere.session.id, hidden.session.id, "no-such-session"],
      projects: [website, secret],
    });
    expect(ids(every).sort()).toEqual([shown, second, other, unreadable, gone].sort());
    for (const id of [unreadable, gone]) {
      expect(every.find((entry) => entry.id === id)).toMatchObject({ todoId: null, sessionId: null, sessionTitle: null, project: null });
    }
    // Asked for by name, what is closed answers exactly as what never was.
    const empty = { entries: [], nextCursor: null, total: 0, degraded: false };
    for (const query of [`todo=${closed}`, `session=${hidden.session.id}`, `project=${secret.ref}`, `project=${secret.id}`, "project=vault:-", "project=support", "project=no:such"]) {
      expect([query, (await list(query)).body]).toEqual([query, empty]);
    }
    expect((await list("project=support:-")).body.total).toBe(0);
    expect((await list("project=platform:-")).body.total).toBe(1);
    expect((await list(`project=${website.ref}&project=${secret.ref}`)).body.total).toBe(2);
  });
});

describe("the project filter", () => {
  // Today whoever may name a board sees all its Todos, so this is asked of a viewer for whom that is not so.
  it("matches through a Todo only when the viewer is shown it, whatever board they may name", async () => {
    const [shown, unshown] = [w.todo("support"), w.todo("support")];
    const ids = [await p.add("board:support"), await p.add("board:support")];
    p.set(ids[0]!, { todo_id: shown });
    p.set(ids[1]!, { todo_id: unshown });
    const website = await p.project("support", "website", shown, unshown);
    const { pageCondition, readPageQuery } = await import("../page-query.js");
    const viewer = { seesTodo: (id: string) => id !== unshown, seesSession: () => true, seesBoard: () => true, toldAs: (id: string) => id };
    const { sql, params } = pageCondition({ db: w.h.db, viewer, stores: ["board:support"], now: new Date().toISOString() },
      readPageQuery(new URLSearchParams({ project: website.ref })));
    expect(w.h.db.prepare(`SELECT id FROM memory_entries WHERE ${sql}`).pluck().all(params)).toEqual([ids[0]]);
  });
});

describe("GET /stores", () => {
  it("answers each readable store with its counts, and no private board's", async () => {
    await p.add("board:support");
    const archived = await p.add("board:support");
    p.set(archived, { archived_at: "2027-01-01T00:00:00.000Z" });
    await p.add("board:vault");
    await hide("vault");
    const { status, body } = await w.person("GET", "/api/memory/stores");
    expect(status).toBe(200);
    expect(body.stores[0]).toEqual({ id: "company", name: "Company", kind: "company", private: false, entries: 0, archived: 0, role: "operator", closed: false });
    expect(body.stores.find((store: { id: string }) => store.id === "board:support"))
      .toEqual({ id: "board:support", name: "Support", kind: "board", private: false, entries: 1, archived: 1, role: "operator", closed: false });
    expect(JSON.stringify(body)).not.toContain("vault");
  });

  it("says an archived department's store is closed, and lists it only while it holds something", async () => {
    await p.add("board:platform");
    for (const slug of ["platform", "walled"]) {
      w.h.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES (?, ?)").run(slug, "2027-01-01T00:00:00.000Z");
    }
    const { stores } = (await w.person("GET", "/api/memory/stores")).body;
    expect(stores.find((store: { id: string }) => store.id === "board:platform")).toMatchObject({ closed: true, entries: 1 });
    expect(stores.map((store: { id: string }) => store.id)).not.toContain("board:walled");
    w.h.db.exec("DELETE FROM department_archives");
  });
});

describe("GET /activity", () => {
  const activity = async (query = "") => (await w.person("GET", `/api/memory/activity?${query}`)).body;

  it("answers the contract's fields, newest first, with a move once", async () => {
    const { session, todo } = await w.working("support-agent", "support");
    const id = await w.write(session.id, "a fact");
    await w.person("POST", `/api/memory/entries/${id}/move`, { store: "company", version: 1 });
    const { activity: lines, nextCursor } = await activity();
    expect(lines.map((line: { action: string }) => line.action)).toEqual(["move", "write"]);
    expect(lines[1]).toEqual({
      id: expect.stringMatching(/^mac_[0-9a-f]{12}$/), at: AT, action: "write", entryId: id, store: "board:support", target: null,
      actor: { kind: "employee", id: "support-agent", name: "SUPPORT-AGENT" }, sessionId: session.id, todoId: todo, rule: "todo", detail: null,
    });
    expect(lines[0]).toMatchObject({ store: "board:support", target: "company", detail: { direction: "out" } });
    expect(nextCursor).toBeNull();
    expect((await activity("store=company")).activity).toMatchObject([{ action: "move", store: "company", target: "board:support" }]);
    expect((await activity("action=write&action=move&actor=support-agent")).activity.map((line: { action: string }) => line.action)).toEqual(["write"]);
    expect((await w.person("GET", "/api/memory/activity?action=nothing")).status).toBe(400);
  });

  it("names no store, Todo, session or entry the viewer may not read", async () => {
    const hidden = await w.working("vault-agent", "vault");
    const open = await w.working("support-agent", "support");
    const id = await w.write(open.session.id, "moves to a board that closes");
    const stays = await p.add("board:support", "stays");
    await w.person("POST", `/api/memory/entries/${id}/move`, { store: "vault", version: 1 });
    // A refused request filed under an open store, naming an entry of the other.
    w.h.db.prepare("INSERT INTO memory_activity (ref, at, action, entry_id, store, actor_kind, session_id, todo_id, rule) VALUES ('mac_refused', ?, 'refused', ?, 'board:support', 'session', ?, ?, 'not_found')")
      .run("2027-01-01T00:00:00.000Z", id, hidden.session.id, hidden.todo);
    await hide("vault", { personalOwner: "user:somebody" });
    const { activity: lines } = await activity();
    expect(JSON.stringify(lines)).not.toContain("vault");
    expect(lines.every((line: { store: string }) => line.store === "board:support")).toBe(true);
    expect(lines.find((line: { action: string }) => line.action === "refused")).toMatchObject({ entryId: null, sessionId: null, todoId: null });
    expect(lines.find((line: { action: string }) => line.action === "move")).toMatchObject({ target: "another store", entryId: id });
    expect(lines.map((line: { entryId: string }) => line.entryId)).toContain(stays);
    for (const query of ["store=vault", "store=board:vault"]) expect((await w.person("GET", `/api/memory/activity?${query}`)).status).toBe(403);
  });

  it("lists a refusal filed under a store that nothing has been written to", async () => {
    const { session } = await w.working("support-agent", "support");
    expect((await w.as(session.id, "POST", "/api/memory/entries", { text: "no", store: "platform" })).status).toBe(403);
    expect((await activity()).activity).toMatchObject([{ action: "refused", store: "board:support", target: "board:platform" }]);
    expect((await activity("store=support")).activity).toHaveLength(1);
  });

  it("pages by ids that say nothing of the lines the viewer is not shown", async () => {
    const made = [await p.add("board:support"), await p.add("board:vault"), await p.add("board:support"), await p.add("board:support")];
    await hide("vault");
    const first = await activity("limit=2");
    const second = await activity(`limit=2&cursor=${first.nextCursor}`);
    const lines = [...first.activity, ...second.activity];
    expect(lines.map((line: { entryId: string }) => line.entryId)).toEqual([made[3], made[2], made[0]]);
    expect(second.nextCursor).toBeNull();
    expect(first.nextCursor).toBe(first.activity[1].id);
    // The same line keeps its id, and an entry's history uses the same one.
    expect((await w.person("GET", `/api/memory/entries/${made[3]}`)).body.history[0].id).toBe(lines[0].id);
    for (const cursor of ["abc", "-1", "1", "mac_000000000000"]) expect((await w.person("GET", `/api/memory/activity?cursor=${cursor}`)).status).toBe(400);
  });

  it("gives lines ids in no order", async () => {
    for (let line = 0; line < 12; line++) await p.add("board:support");
    const refs = w.h.db.prepare("SELECT ref FROM memory_activity ORDER BY id").pluck().all() as string[];
    expect(refs).toHaveLength(12);
    for (const sorted of [[...refs].sort(), [...refs].sort().reverse()]) expect(refs).not.toEqual(sorted);
  });

  it("goes on from a cursor whose line the viewer may no longer read, skipping nothing", async () => {
    const made = [await p.add("board:support"), await p.add("board:support"), await p.add("board:vault"), await p.add("board:support")];
    const first = await activity("limit=2");
    expect(first.activity.map((line: { entryId: string }) => line.entryId)).toEqual([made[3], made[2]]);
    await hide("vault");
    const reply = await w.person("GET", `/api/memory/activity?limit=2&cursor=${first.nextCursor}`);
    expect(reply.status).toBe(200);
    expect(reply.body.activity.map((line: { entryId: string }) => line.entryId)).toEqual([made[1], made[0]]);
  });
});
