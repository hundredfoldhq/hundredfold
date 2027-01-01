/** Pin, move and delete for good, with the indexer and a backend that can be held mid-call. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryRuntime } from "../runtime.js";
import type { MemoryWorld } from "./api-world.js";
import { pageWorld, type PageWorld } from "./page-world.js";
import type { SteppedBackend } from "./stepped-backend.js";

let w: MemoryWorld;
let p: PageWorld;
let backend: SteppedBackend;
let runtime: MemoryRuntime;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = pageWorld(w);
}, 60_000);
afterAll(async () => { await w?.h.close(); });
afterEach(() => backend.releaseAll());
beforeEach(async () => {
  await runtime?.stop();
  w.reset();
  const { startMemoryRuntime } = await import("../runtime.js");
  const stepped = await import("./stepped-backend.js");
  backend = new stepped.SteppedBackend();
  runtime = startMemoryRuntime({ getConfig: () => w.h.context.config, createBackend: () => backend });
  await runtime.settle();
});
afterAll(async () => { await runtime?.stop(); });

/** Private to somebody else, so the signed-in operator is no member of it. */
const hide = async (department: string) =>
  (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department, { personalOwner: "user:somebody" });
const url = (id: string, suffix = "") => `/api/memory/entries/${id}${suffix}`;
const actions = (id: string) => w.h.db.prepare("SELECT action FROM memory_activity WHERE entry_id = ? ORDER BY id").pluck().all(id) as string[];
const row = (id: string) => w.h.db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(id) as Record<string, unknown> | undefined;
const jobs = () => w.h.db.prepare("SELECT op FROM memory_index_jobs ORDER BY id").pluck().all() as string[];

/** Run the queued jobs to the end. */
async function index() {
  for (let pass = 0; pass < 4; pass += 1) {
    runtime.tick();
    await runtime.settle();
  }
}

async function until(done: () => boolean) {
  for (let pass = 0; pass < 200 && !done(); pass += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(done()).toBe(true);
}

describe("PUT /entries/:id/pin", () => {
  it("pins and unpins, changing no version, and no strength while it is pinned", async () => {
    const id = await p.add("board:support");
    p.set(id, { strength_at: "2020-01-01T00:00:00.000Z" });
    const pinned = await w.person("PUT", url(id, "/pin"), { pinned: true });
    expect([pinned.status, pinned.body.entry.pinned, pinned.body.entry.version, pinned.body.entry.strength < 0.01]).toEqual([200, true, 1, true]);
    expect((await w.person("PUT", url(id, "/pin"), { pinned: true })).status).toBe(200);
    expect((await w.person("PUT", url(id, "/pin"), { pinned: false })).body.entry).toMatchObject({ pinned: false, strength: expect.any(Number) });
    expect(actions(id)).toEqual(["write", "pin", "unpin"]);
  });

  it("takes true or false, and never pins an archived entry", async () => {
    const { session } = await w.working("support-agent", "support");
    const id = await w.write(session.id, "a fact");
    expect((await w.person("PUT", url(id, "/pin"), { pinned: "yes" })).status).toBe(400);
    await w.person("POST", url(id, "/archive"), { version: 1 });
    expect((await w.person("PUT", url(id, "/pin"), { pinned: true })).body.code).toBe("not_allowed");
    expect(row(id)).toMatchObject({ pinned_at: null });
  });

  it("is taken off by a person's archiving, which records both", async () => {
    const id = await p.add("board:support");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    expect((await w.person("POST", url(id, "/archive"), { version: 1 })).body.entry).toMatchObject({ pinned: false, archivedReason: "person" });
    expect(actions(id)).toEqual(["write", "pin", "unpin", "archive"]);
  });
});

describe("POST /entries/:id/move", () => {
  it("moves between stores, taking the pin off and keeping where it was first written", async () => {
    const id = await p.add("board:support");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    const moved = await w.person("POST", url(id, "/move"), { store: "platform", version: 1 });
    expect([moved.status, moved.body.entry]).toEqual([200, expect.objectContaining({ store: "board:platform", movedFrom: "board:support", pinned: false, version: 2 })]);
    const again = await w.person("POST", url(id, "/move"), { store: "company", version: 2 });
    expect(again.body.entry).toMatchObject({ store: "company", movedFrom: "board:support", pinned: false });
    expect((await w.person("GET", url(id))).body.history.map((line: { action: string }) => line.action)).toEqual(["write", "pin", "unpin", "move", "move"]);
  });

  it("takes the pin off a board's entry moved to company, saying so to the store it left and not to the one it reaches", async () => {
    const id = await p.add("board:support");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    await w.person("POST", url(id, "/move"), { store: "company", version: 1 });
    expect(row(id)).toMatchObject({ pinned_at: null, pinned_by: null });
    const lines = async (store: string) => ((await w.person("GET", `/api/memory/activity?store=${store}`)).body.activity as Array<{ action: string }>)
      .map((line) => line.action);
    expect(await lines("board:support")).toContain("unpin");
    expect((await lines("company")).filter((action) => action.endsWith("pin"))).toEqual([]);
  });

  it("takes the pin off an entry leaving a private store", async () => {
    (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, "vault");
    const id = await p.add("board:vault");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    const moved = await w.person("POST", url(id, "/move"), { store: "company", version: 1, confirm: true });
    expect([moved.status, moved.body.entry.pinned]).toEqual([200, false]);
  });

  it("keeps the pin of an entry moved to the store it is in", async () => {
    const id = await p.add("board:support");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    expect((await w.person("POST", url(id, "/move"), { store: "support", version: 1 })).body.entry).toMatchObject({ pinned: true, version: 1 });
    expect(actions(id)).toEqual(["write", "pin"]);
  });

  it.each(["move", "unpin"])("gives a long-pinned entry its full strength when its pin comes off (%s), so the sweep leaves it", async (how) => {
    const id = await p.add("board:support");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    p.set(id, { strength_at: "2020-01-01T00:00:00.000Z" });
    if (how === "move") await w.person("POST", url(id, "/move"), { store: "company", version: 1 });
    else await w.person("PUT", url(id, "/pin"), { pinned: false });
    const { sweepFaded } = await import("../sweep.js");
    expect(sweepFaded(w.h.db, new Date())).toBe(0);
    expect((await w.person("GET", url(id))).body.entry).toMatchObject({ pinned: false, archivedAt: null, version: how === "move" ? 2 : 1 });
    expect((await w.person("GET", url(id))).body.entry.strength).toBeCloseTo(1, 5);
  });

  it("refuses a stale version, a session, a store the mover may not use either way and an archived department", async () => {
    const { session } = await w.working("support-agent", "support");
    const id = await w.write(session.id, "a fact");
    expect((await w.as(session.id, "POST", url(id, "/move"), { store: "company", version: 1 })).body.code).toBe("not_allowed");
    expect((await w.person("POST", url(id, "/move"), { store: "company", version: 9 })).body).toMatchObject({ code: "version_conflict", current: { id } });
    expect((await w.person("POST", url(id, "/move"), { version: 1 })).status).toBe(400);
    const held = await p.add("board:vault");
    await hide("vault");
    for (const store of ["vault", "board:no-such", "personal"]) {
      expect((await w.person("POST", url(id, "/move"), { store, version: 1 })).body.code).toBe("store_not_available");
    }
    expect((await w.person("POST", url(held, "/move"), { store: "company", version: 1 })).status).toBe(404);
    w.h.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-01T00:00:00.000Z')").run();
    expect((await w.person("POST", url(id, "/move"), { store: "platform", version: 1 })).body.code).toBe("store_closed");
    w.h.db.exec("DELETE FROM department_archives");
    expect(row(id)).toMatchObject({ store: "board:support", version: 1 });
  });
});

/** Every value of every memory table, the word index's own blocks included, as text. */
function everythingKept(): string {
  const tables = w.h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'memory_%' OR name = 'session_memory_scope')").pluck().all() as string[];
  expect(tables).toEqual(expect.arrayContaining(["memory_entries", "memory_activity", "memory_index_jobs", "memory_entries_fts_data", "memory_entries_fts_idx"]));
  return tables.flatMap((table) => (w.h.db.prepare(`SELECT * FROM ${table}`).raw().all() as unknown[][]).flat())
    .map((value) => (Buffer.isBuffer(value) ? value.toString("latin1") : String(value))).join("\n");
}

async function archived(id: string, version = 1) {
  const reply = await w.person("POST", url(id, "/archive"), { version });
  expect(reply.status).toBe(200);
  return reply.body.entry.version as number;
}

const destroy = (id: string, version: number) => w.person("DELETE", url(id), { version, confirm: true });

describe("DELETE /entries/:id", () => {
  it("takes only an archived entry, with confirmation and the version read", async () => {
    const id = await p.add("board:support");
    expect((await destroy(id, 1)).body.code).toBe("not_archived");
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    expect((await destroy(id, 1)).status).toBe(409);
    await archived(id);
    for (const body of [{ version: 2 }, { version: 2, confirm: false }, { version: 2, confirm: "true" }, { confirm: true }]) {
      expect([body, (await w.person("DELETE", url(id), body)).status]).toEqual([body, 400]);
    }
    expect((await destroy(id, 1)).body.code).toBe("version_conflict");
    expect(row(id)).toBeDefined();
    const gone = await destroy(id, 2);
    expect([gone.status, gone.body]).toEqual([200, { deleted: true }]);
    expect((await w.person("GET", url(id))).status).toBe(404);
    expect((await destroy(id, 2)).status).toBe(404);
  });

  it("leaves no memory table holding the words, and keeps who did it and when", async () => {
    // Enough other words that the index has many blocks and terms of its own to lose ours among.
    const filler = w.h.db.prepare(
      `INSERT INTO memory_entries (id, store, text, kind, writer_kind, deposited, created_at, updated_at, version, strength_base, strength_at, recall_count, index_state)
       VALUES (?, 'board:platform', ?, 'fact', 'person', 0, @at, @at, 1, 1, @at, 0, 'none')`,
    );
    w.h.db.transaction(() => {
      for (let index = 0; index < 2000; index += 1) {
        filler.run(`mem_filler${index}`, `zyx${index} filler${index} quokka${index * 7} heron${index * 13}`, { at: "2027-01-01T00:00:00.000Z" });
      }
    })();
    const id = await p.add("board:support", "the earlier wording zyxwvbefore1234");
    await w.person("PATCH", url(id), { text: "the password is zyxwvafter5678", version: 1 });
    await index();
    expect(everythingKept()).toContain("zyxwvafter5678");
    const version = await archived(id, 2);
    await index();
    expect((await destroy(id, version)).status).toBe(200);
    const kept = everythingKept();
    for (const words of ["zyxwv", "wvbefore", "wvafter", "before1234", "after5678"]) expect([words, kept.includes(words)]).toEqual([words, false]);
    expect(actions(id)).toEqual(["write", "edit", "archive", "delete"]);
    const line = (await w.person("GET", "/api/memory/activity?action=delete")).body.activity[0];
    expect(line).toMatchObject({ entryId: id, store: "board:support", actor: { kind: "person" }, at: expect.any(String), detail: null });
    expect([...backend.copies.values()].map((copy) => copy.entryId)).not.toContain(id);
  });

  /** Words that differ only at their ends, so that the key of a page is a whole word or all but. */
  async function keyedWords(): Promise<void> {
    await p.add("board:platform");
    const add = w.h.db.prepare(
      `INSERT INTO memory_entries (id, store, text, kind, writer_kind, deposited, created_at, updated_at, version, strength_base, strength_at, recall_count, index_state, archived_at, archived_reason)
       VALUES (?, 'board:platform', ?, 'fact', 'person', 0, @at, @at, 1, 1, @at, 0, 'none', @at, 'person')`,
    );
    w.h.db.transaction(() => {
      for (let index = 0; index < 4000; index += 1) {
        add.run(`mem_key${index}`, `correcthorsebatterystaple${String(index).padStart(5, "0")}`, { at: "2027-01-01T00:00:00.000Z" });
      }
    })();
    w.h.db.exec("INSERT INTO memory_entries_fts(memory_entries_fts) VALUES ('optimize')");
  }

  const pageKeys = () => (w.h.db.prepare("SELECT term FROM memory_entries_fts_idx").pluck().all() as Buffer[]).map((key) => key.toString("latin1").slice(1));
  const idOf = (word: string) => w.h.db.prepare("SELECT id FROM memory_entries WHERE text = ?").pluck().get(word) as string;
  const inIndex = (word: string) => ["memory_entries_fts_data", "memory_entries_fts_idx"]
    .some((table) => (w.h.db.prepare(`SELECT * FROM ${table}`).raw().all() as unknown[][]).flat().some((value) => Buffer.isBuffer(value) && value.includes(word)));
  /** FTS5's own check, the index against the entries' text too: it throws when they differ. */
  const sound = () => w.h.db.exec("INSERT INTO memory_entries_fts(memory_entries_fts, rank) VALUES ('integrity-check', 1)");

  /** What deleting the row alone, and then `optimize` alone, would leave of the word. Changes nothing. */
  function leftByLess(word: string): boolean[] {
    const left: boolean[] = [];
    const undo = new Error("undo");
    expect(() => w.h.db.transaction(() => {
      w.h.db.prepare("DELETE FROM memory_entries WHERE text = ?").run(word);
      left.push(inIndex(word));
      w.h.db.exec("INSERT INTO memory_entries_fts(memory_entries_fts) VALUES ('optimize')");
      left.push(inIndex(word));
      throw undo;
    })()).toThrow(undo);
    return left;
  }

  it("leaves no word behind that keyed a page of the word index, one delete after another", async () => {
    await keyedWords();
    // The second is deleted from the index as the first delete left it: in one segment.
    for (const which of ["first", "second"]) {
      const word = pageKeys().find((key) => /^correcthorsebatterystaple\d{5}$/.test(key))!;
      expect([which, word]).toEqual([which, expect.any(String)]);
      expect([which, leftByLess(word)]).toEqual([which, [true, true]]);
      expect((await destroy(idOf(word), 1)).status).toBe(200);
      expect([which, inIndex(word), everythingKept().includes(word)]).toEqual([which, false, false]);
      sound();
    }
  });

  it("leaves a sound, empty index when the only entry is deleted", async () => {
    const id = await p.add("board:support", "xylographic");
    await archived(id);
    expect((await destroy(id, 2)).status).toBe(200);
    expect(inIndex("ylographic")).toBe(false);
    sound();
    // It still takes and finds words.
    await p.add("board:support", "afterwards");
    expect((await w.person("GET", "/api/memory/entries?q=afterwards")).body.total).toBe(1);
    sound();
  });

  it("keeps the entry, and says so, when the words cannot be cleared", async () => {
    await keyedWords();
    const word = pageKeys().find((key) => /^correcthorsebatterystaple\d{5}$/.test(key))!;
    const id = idOf(word);
    // No room to write the index again, as on a full disk: the free pages are used up and no more are allowed.
    const pages = (name: string) => w.h.db.pragma(name, { simple: true }) as number;
    const room = pages("max_page_count");
    w.h.db.exec("CREATE TABLE used_up (bytes BLOB)");
    while (pages("freelist_count") > 0) w.h.db.prepare("INSERT INTO used_up VALUES (zeroblob(3000))").run();
    w.h.db.pragma(`max_page_count = ${pages("page_count")}`);
    let reply;
    try {
      reply = await destroy(id, 1);
    } finally {
      w.h.db.pragma(`max_page_count = ${room}`);
      w.h.db.exec("DROP TABLE used_up");
    }
    expect(reply.status).toBe(500);
    expect(row(id)).toBeDefined();
    expect(actions(id)).toEqual([]);
    sound();
    expect((await destroy(id, 1)).status).toBe(200);
  });

  it("removes the copy a first put makes after its row has gone", async () => {
    const hold = backend.hold("put");
    const id = await p.add("board:support", "in flight");
    runtime.tick();
    await until(() => hold.arrived() === 1);
    expect((await destroy(id, await archived(id))).status).toBe(200);
    expect(backend.copies.size).toBe(0);
    hold.release();
    await index();
    expect([backend.copies.size, jobs(), row(id)]).toEqual([0, [], undefined]);
  });

  it("removes the copy whose removal is still queued or in flight", async () => {
    const id = await p.add("board:support", "indexed");
    await index();
    expect(backend.copies.size).toBe(1);
    const hold = backend.hold("remove");
    const version = await archived(id);
    runtime.tick();
    await until(() => hold.arrived() === 1);
    expect((await destroy(id, version)).status).toBe(200);
    hold.release();
    await index();
    expect([backend.copies.size, jobs()]).toEqual([0, []]);
  });

  it("is refused to a session, and for a private board's store", async () => {
    const { session } = await w.working("support-agent", "support");
    const id = await w.write(session.id, "a fact");
    const held = await p.add("board:vault");
    await archived(id);
    await archived(held);
    expect((await w.as(session.id, "DELETE", url(id), { version: 2, confirm: true })).body.code).toBe("not_allowed");
    await hide("vault");
    expect((await destroy(held, 2)).status).toBe(404);
    expect([row(id), row(held)]).toEqual([expect.anything(), expect.anything()]);
  });
});

describe("a search that waits on the index", () => {
  const search = (query = "q=heron") => w.person("GET", `/api/memory/entries?${query}`);

  it("answers what the index finds, without strengthening it", async () => {
    const id = await p.add("board:support", "the heron flies");
    await index();
    const reply = await search("q=a+heron+somewhere");
    expect([reply.status, reply.body.degraded, reply.body.total, reply.body.nextCursor]).toEqual([200, false, 1, null]);
    expect(row(id)).toMatchObject({ recall_count: 0 });
  });

  it("asks again what may be read before it answers", async () => {
    await p.add("board:vault", "the vault heron");
    await p.add("board:support", "the support heron");
    await index();
    const honest = backend.search.bind(backend);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let arrived = false;
    backend.search = async (...args) => { arrived = true; await held; return honest(...args); };
    const reply = search();
    await until(() => arrived);
    await hide("vault");
    release();
    const { body } = await reply;
    expect([body.entries.map((entry: { text: string }) => entry.text), body.total]).toEqual([["the support heron"], 1]);
  });
});
