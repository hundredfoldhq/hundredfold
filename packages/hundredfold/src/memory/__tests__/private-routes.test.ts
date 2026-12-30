/**
 * Every route that can reach a private store: a member has it by their role on the board, and to anyone else it cannot be
 * told from a store that is not there. Delete for good, moving out, and what the operator's routes count.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Member } from "../../accounts/__tests__/board-harness.js";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";

let w: MemoryWorld;
let p: PrivateWorld;
let olwen: Member;
let coll: Member;
let vera: Member;
let outsider: Member;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
  olwen = await w.h.join("olwen@example.test", "owner", "ops", "Olwen");
  coll = await w.h.join("cole@example.test", "collaborator", "ops", "Cole");
  vera = await w.h.join("vera@example.test", "viewer", "ops", "Vera");
  outsider = await w.h.join("otto@example.test", "owner", "support", "Otto");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

/** The ops board made private by its own owner, so the operator is no member. */
function hideOps(): void {
  w.h.db.prepare("INSERT OR REPLACE INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES ('ops', 1, NULL, ?, '2026-01-01')")
    .run(`user:${olwen.userId}`);
}

const TEXT = "ops heron rota";
const gone = { error: "No such memory entry.", code: "not_found" };
const notYours = { error: "That store is not available to you.", code: "store_not_available" };

const asMember = (member: Member) => (method: string, url: string, body?: unknown) =>
  w.h.as(member, method, url.replace("/api/memory/", "/api/member/memory/"), body);

async function write(member: Member, store: string, text = TEXT): Promise<string> {
  const reply = await asMember(member)("POST", "/api/memory/entries", { store, text });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.id as string;
}

const byId = (id: string, store = "support"): ReadonlyArray<[string, string, unknown?]> => [
  ["GET", `/api/memory/entries/${id}`],
  ["PATCH", `/api/memory/entries/${id}`, { text: "x", version: 1 }],
  ["DELETE", `/api/memory/entries/${id}`, { version: 1, confirm: true }],
  ["POST", `/api/memory/entries/${id}/archive`, { version: 1 }],
  ["POST", `/api/memory/entries/${id}/restore`, { version: 1 }],
  ["PUT", `/api/memory/entries/${id}/pin`, { pinned: true }],
  ["POST", `/api/memory/entries/${id}/move`, { store, version: 1 }],
];

describe("to someone who is no member, a private store", () => {
  /** An entry in the private store and one in an open store the asker may write to. */
  async function stocked() {
    hideOps();
    const hidden = await write(olwen, "ops");
    const open = (await w.person("POST", "/api/memory/entries", { store: "support", text: "support heron" })).body.id as string;
    return { hidden, open };
  }

  const askers: ReadonlyArray<[string, () => (method: string, url: string, body?: unknown) => ReturnType<MemoryWorld["person"]>]> = [
    ["the operator", () => w.person],
    ["an owner of another board", () => asMember(outsider)],
  ];

  it.each(askers)("is in no list, count, search, filter or line of Activity of %s", async (_who, asker) => {
    await stocked();
    const ask = asker();
    for (const url of ["/api/memory/entries", "/api/memory/entries?q=heron", "/api/memory/entries?state=archived", "/api/memory/stores", "/api/memory/activity"]) {
      const reply = await ask("GET", url);
      expect(reply.status, url).toBe(200);
      expect([url, /ops|Ops/.test(reply.text.replace(/"(id|entryId)":"[^"]*"/g, ""))]).toEqual([url, false]);
    }
    expect((await ask("GET", "/api/memory/entries?q=rota")).body).toMatchObject({ total: 0, entries: [] });
  });

  it.each(askers)("answers %s as a store that is not there, by name", async (_who, asker) => {
    const { open } = await stocked();
    const ask = asker();
    for (const name of ["ops", "board:ops", "board:no-such"]) {
      for (const [method, url, body] of [
        ["GET", `/api/memory/entries?store=${name}`], ["GET", `/api/memory/activity?store=${name}`],
        ["POST", "/api/memory/entries", { text: "x", store: name }], ["POST", `/api/memory/entries/${open}/move`, { store: name, version: 1 }],
      ] as const) {
        const reply = await ask(method, url, body);
        expect([name, method, url, reply.status, reply.body]).toEqual([name, method, url, 403, notYours]);
      }
    }
  });

  it.each(askers)("answers %s as an entry that is not there, by its id", async (_who, asker) => {
    const { hidden } = await stocked();
    const ask = asker();
    const before = p.entries();
    for (const id of [hidden, "mem_000000000000"]) {
      for (const [method, url, body] of byId(id)) {
        const reply = await ask(method, url, body);
        expect([method, url, reply.status, reply.body]).toEqual([method, url, 404, gone]);
      }
    }
    expect(p.entries()).toEqual(before);
  });

  it("is refused to the operator's adopt and reindex as a store that is not there", async () => {
    await stocked();
    for (const store of ["ops", "board:no-such"]) {
      for (const [url, body] of [["adopt", { store, namespace: "a-bank", entries: [] }], ["reindex", { store }]] as const) {
        const reply = await w.person("POST", `/api/memory/${url}`, body);
        expect([store, url, reply.status, reply.body]).toEqual([store, url, 403, notYours]);
      }
    }
  });
});

describe("another person's personal store, with what they wrote in it", () => {
  /** Cole's own store, holding an entry they wrote on the page and one their chat deposited. */
  async function theirs() {
    const chat = p.actingFor(`user:${coll.userId}`);
    const deposited = await w.as(chat, "POST", "/api/memory/entries", { text: "heron at noon", store: "personal" });
    expect(deposited.status, deposited.text).toBe(201);
    const board = w.h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(`user:${coll.userId}`) as string;
    const written = await write(coll, `board:${board}`, "heron at dusk");
    return { board, chat, ids: [deposited.body.id as string, written] };
  }

  async function ownBoard(member: Member): Promise<string> {
    const reply = await w.h.as(member, "GET", "/api/member/boards/personal");
    expect(reply.status, reply.text).toBe(200);
    return reply.body.department as string;
  }

  const views = (board: string, chat: string) => [
    "/api/memory/stores", "/api/memory/entries", "/api/memory/entries?q=heron", "/api/memory/entries?state=archived",
    "/api/memory/entries?state=pinned", `/api/memory/entries?writer=user:${coll.userId}`, `/api/memory/entries?session=${chat}`,
    "/api/memory/activity", `/api/memory/activity?actor=user:${coll.userId}`,
  ].map((url) => [url, board] as const);

  it("is not shown to the operator in any list, count, filter or line, or at its own address", async () => {
    const { board, chat, ids } = await theirs();
    for (const [url] of views(board, chat)) {
      const reply = await w.person("GET", url);
      expect([url, reply.status]).toEqual([url, 200]);
      expect([url, reply.text.includes("heron"), reply.text.includes(`board:${board}`), ids.some((id) => reply.text.includes(id))])
        .toEqual([url, false, false, false]);
    }
    for (const url of [`/api/memory/entries?store=board:${board}`, `/api/memory/activity?store=board:${board}`]) {
      expect([url, (await w.person("GET", url)).body]).toEqual([url, notYours]);
    }
    for (const id of ids) expect((await w.person("GET", `/api/memory/entries/${id}`)).body).toEqual(gone);
    // And their own chat's deposit and page write are there for them.
    const mine = await w.h.as(coll, "GET", "/api/member/memory/entries");
    expect(ids.every((id) => mine.text.includes(id))).toBe(true);
  });

  it("is called Personal to them, whatever its board's slug had to be", async () => {
    // Somebody else took the plain slug first.
    await write(olwen, `board:${await ownBoard(olwen)}`);
    const { board } = await theirs();
    expect(board).not.toBe("personal");
    const answered = async (url: string) => (await w.h.as(coll, "GET", `/api/member/memory/${url}`)).body;
    expect((await answered("stores")).stores).toContainEqual(expect.objectContaining({ id: `board:${board}`, name: "Personal", kind: "personal" }));
    expect((await answered(`entries?store=board:${board}`)).entries.map((entry: { storeName: string }) => entry.storeName)).toEqual(["Personal", "Personal"]);
    const added = await w.h.as(coll, "POST", "/api/member/memory/entries", { store: `board:${board}`, text: "heron again" });
    expect(added.body.storeName).toBe("Personal");
  });

  it("is listed to nobody once their account is off, a grant of its board making no difference", async () => {
    const { board } = await theirs();
    w.h.db.prepare("INSERT INTO board_members (user_id, department, role, granted_by, granted_at) VALUES (?, ?, 'owner', 'x', '2026-01-01')")
      .run(olwen.userId, board);
    w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(coll.userId);
    try {
      for (const [who, reply] of [
        ["the operator", await w.person("GET", "/api/memory/stores")],
        ["a member with a grant of the board", await w.h.as(olwen, "GET", "/api/member/memory/stores")],
      ] as const) {
        expect([who, reply.status, reply.text.includes(`board:${board}`)]).toEqual([who, 200, false]);
      }
    } finally {
      w.h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(coll.userId);
      w.h.db.prepare("DELETE FROM board_members WHERE user_id = ? AND department = ?").run(olwen.userId, board);
    }
  });
});

describe("what a bank adopted before a store was private says of it", () => {
  const adopt = (store: string, namespace: string, ...ids: string[]) =>
    w.person("POST", "/api/memory/adopt", { store, namespace, entries: ids.map((id) => ({ id, text: TEXT })) });

  it("is that its namespace is in use, in the words an open store's gets, once the board is made private", async () => {
    expect((await adopt("support", "first-bank", "bank-1")).body).toMatchObject({ adopted: 1 });
    expect((await adopt("ops", "second-bank", "bank-2")).body).toMatchObject({ adopted: 1 });
    p.hideFromAll("support");
    for (const namespace of ["first-bank", "second-bank"]) {
      const reply = await adopt("company", namespace);
      expect([namespace, reply.status, reply.body]).toEqual([namespace, 409, { error: "That namespace is in use.", code: "namespace_in_use" }]);
    }
  });

  it("is that an id is in use, in the words an open store's gets, once its entry has moved into a private one", async () => {
    expect((await adopt("support", "first-bank", "bank-1", "bank-2")).body).toMatchObject({ adopted: 2 });
    p.hide("platform");
    const moved = await w.person("POST", "/api/memory/entries/bank-1/move", { store: "platform", version: 1 });
    expect(moved.body.entry).toMatchObject({ store: "board:platform", private: true });
    const reply = await adopt("company", "third-bank", "bank-1", "bank-2");
    expect(reply.body).toMatchObject({ adopted: 0, rejected: [{ line: 1, reason: "this id is in use" }, { line: 2, reason: "this id is in use" }] });
  });
});

describe("a private board's members, by their role", () => {
  const listed = async (ask: ReturnType<typeof asMember>) =>
    ((await ask("GET", "/api/memory/stores")).body.stores as Array<{ id: string; role: string; private: boolean }>).find((store) => store.id === "board:ops");

  it("see the store as private, and the viewer only reads it", async () => {
    hideOps();
    const id = await write(coll, "ops");
    for (const [member, role] of [[olwen, "owner"], [coll, "collaborator"], [vera, "viewer"]] as const) {
      expect(await listed(asMember(member))).toMatchObject({ role, private: true });
    }
    const read = await asMember(vera)("GET", `/api/memory/entries/${id}`);
    expect(read.body).toMatchObject({ entry: { private: true, text: TEXT }, can: { edit: false, archive: false, delete: false } });
    expect(read.body.privateNotice).toBeUndefined();
    expect((await asMember(vera)("POST", "/api/memory/entries", { store: "ops", text: "x" })).body).toEqual(notYours);
    expect((await asMember(vera)("PATCH", `/api/memory/entries/${id}`, { text: "x", version: 1 })).body.code).toBe("not_allowed");
    expect((await asMember(coll)("PUT", `/api/memory/entries/${id}/pin`, { pinned: true })).status).toBe(200);
  });

  it("let its owner alone delete for good", async () => {
    hideOps();
    const id = await write(coll, "ops");
    const url = `/api/memory/entries/${id}`;
    expect((await asMember(coll)("POST", `${url}/archive`, { version: 1 })).status).toBe(200);
    expect((await asMember(coll)("GET", url)).body.can.delete).toBe(false);
    expect((await asMember(coll)("DELETE", url, { version: 2, confirm: true })).body.code).toBe("not_allowed");
    expect((await asMember(olwen)("GET", url)).body.can.delete).toBe(true);
    expect((await asMember(olwen)("DELETE", url, { version: 2, confirm: true })).body).toEqual({ deleted: true });
  });

  it("give a personal store's owner the same, and show it to nobody else", async () => {
    const chat = p.actingFor(`user:${vera.userId}`);
    const id = (await w.as(chat, "POST", "/api/memory/entries", { text: TEXT, store: "personal" })).body.id as string;
    const url = `/api/memory/entries/${id}`;
    const board = w.h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(`user:${vera.userId}`) as string;
    const mine = ((await asMember(vera)("GET", "/api/memory/stores")).body.stores as Array<Record<string, unknown>>).find((store) => store.id === `board:${board}`);
    expect(mine).toMatchObject({ kind: "personal", private: true, role: "owner", entries: 1 });
    expect((await w.person("GET", url)).body).toEqual(gone);
    expect((await asMember(olwen)("GET", url)).body).toEqual(gone);
    expect((await asMember(vera)("POST", `${url}/archive`, { version: 1 })).status).toBe(200);
    expect((await asMember(vera)("DELETE", url, { version: 2, confirm: true })).body).toEqual({ deleted: true });
  });

  it("include the operator who made the board private, as its owner", async () => {
    p.hide("platform");
    const id = (await w.person("POST", "/api/memory/entries", { store: "platform", text: TEXT })).body.id as string;
    expect((await w.person("GET", "/api/memory/stores")).body.stores.find((store: { id: string }) => store.id === "board:platform"))
      .toMatchObject({ role: "owner", private: true });
    await w.person("POST", `/api/memory/entries/${id}/archive`, { version: 1 });
    expect((await w.person("DELETE", `/api/memory/entries/${id}`, { version: 2, confirm: true })).body).toEqual({ deleted: true });
  });
});

describe("moving an entry out of a private store", () => {
  it("is asked for twice, naming who will be able to read it", async () => {
    p.hide("platform");
    const id = (await w.person("POST", "/api/memory/entries", { store: "platform", text: TEXT })).body.id as string;
    const url = `/api/memory/entries/${id}/move`;
    const before = p.entries();
    const asked = await w.person("POST", url, { store: "support", version: 1 });
    expect([asked.status, asked.body]).toEqual([409, { error: expect.any(String), code: "confirm_move", readers: expect.arrayContaining(["Otto"]) }]);
    expect((await w.person("POST", url, { store: "support", version: 1, confirm: "yes" })).status).toBe(400);
    expect(p.entries()).toEqual(before);
    const moved = await w.person("POST", url, { store: "support", version: 1, confirm: true });
    expect(moved.body.entry).toMatchObject({ store: "board:support", private: false, movedFrom: "board:platform" });
  });

  it("names to a member only the people they may be told of, and counts the rest", async () => {
    hideOps();
    const id = await write(olwen, "ops");
    w.h.db.prepare("INSERT OR REPLACE INTO board_members (department, user_id, role, granted_by, granted_at) SELECT 'support', user_id, 'collaborator', granted_by, granted_at FROM board_members WHERE user_id = ? AND department = 'ops'")
      .run(olwen.userId);
    const asked = await asMember(olwen)("POST", `/api/memory/entries/${id}/move`, { store: "support", version: 1 });
    expect(asked.status, asked.text).toBe(409);
    expect(asked.body.readers).toEqual(expect.arrayContaining(["Olwen", "Otto"]));
    // The instance's owners read it too and share no board with this member.
    expect(asked.body.readers).not.toContain("olive");
    expect(asked.body.otherReaders).toBeGreaterThanOrEqual(1);
  });

  it("answers a target the mover may not use before naming anybody", async () => {
    hideOps();
    const id = await write(coll, "ops");
    for (const store of ["support", "company", "no-such"]) {
      expect((await asMember(coll)("POST", `/api/memory/entries/${id}/move`, { store, version: 1 })).body).toEqual(notYours);
    }
  });

  it("asks nothing of a move between open stores, into a private one, or to where the entry is", async () => {
    const id = (await w.person("POST", "/api/memory/entries", { store: "support", text: TEXT })).body.id as string;
    const url = `/api/memory/entries/${id}/move`;
    expect((await w.person("POST", url, { store: "company", version: 1 })).status).toBe(200);
    p.hide("platform");
    expect((await w.person("POST", url, { store: "platform", version: 2 })).status).toBe(200);
    expect((await w.person("POST", url, { store: "platform", version: 3 })).status).toBe(200);
  });
});

describe("what the operator's status counts", () => {
  it("is the jobs of the stores they may read, a removal in a private one's namespace among those left out", async () => {
    hideOps();
    const hidden = await write(olwen, "ops");
    w.h.db.prepare("UPDATE memory_entries SET index_ref = 'ref-1' WHERE id = ?").run(hidden);
    const { memoryService } = await import("../runtime.js");
    memoryService().archive({ stores: ["board:ops"], id: hidden, version: 1, by: { kind: "person", id: `user:${olwen.userId}` }, allowPinned: true });
    const status = async () => (await w.person("GET", "/api/memory/status")).body;
    expect(await status()).toMatchObject({ pendingJobs: 0, oldestPendingAt: null });
    await w.person("POST", "/api/memory/entries", { store: "company", text: "company fact" });
    expect(await status()).toMatchObject({ pendingJobs: 1, oldestPendingAt: expect.any(String) });
    expect(w.h.db.prepare("SELECT count(*) FROM memory_index_jobs").pluck().get()).toBe(3);
  });
});
