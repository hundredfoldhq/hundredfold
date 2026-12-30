/** `POST /adopt` and `POST /reindex` over real HTTP, through every gate ahead of them. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import { InMemoryBackend } from "../test-support/in-memory-backend.js";

let w: MemoryWorld;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const hide = async (department: string) => (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department);

const BANK = "old-bank";
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, text: `the ${id} fact`, ...over });
// Dated, as an export is: a row without a date is given the time of adoption.
const dated = (id: string, over: Record<string, unknown> = {}) => row(id, { createdAt: "2025-02-01T00:00:00Z", ...over });
const rows = [dated("a1"), dated("a2", { kind: "log", strength: 0.4, recallCount: 3, writer: "old-agent", createdAt: "2025-03-01T10:00:00+01:00" }), dated("a3")];

const body = (over: Record<string, unknown> = {}) => ({ store: "company", namespace: BANK, entries: rows, ...over });
const adopt = (over: Record<string, unknown> = {}) => w.person("POST", "/api/memory/adopt", body(over));
const reindex = (over: Record<string, unknown> = {}) => w.person("POST", "/api/memory/reindex", over);
const answer = (over: Record<string, unknown> = {}) => ({ adopted: 3, skipped: 0, fading: 0, rejected: [], ...over });

const entries = () => w.h.db.prepare(
  `SELECT id, store, text, kind, writer_kind, writer, created_at, strength_base, recall_count, archived_reason, index_ref, index_state
     FROM memory_entries ORDER BY id`).all() as Array<Record<string, unknown>>;
const storeRow = (id: string) => w.h.db.prepare("SELECT namespace, indexed_on FROM memory_stores WHERE id = ?").get(id) as
  { namespace: string; indexed_on: string | null } | undefined;
const jobs = () => w.h.db.prepare("SELECT entry_id, op, ref, namespace FROM memory_index_jobs ORDER BY id").all() as Array<Record<string, unknown>>;
const serverKeyNow = async () => (await import("../reindex.js")).serverKey("http://127.0.0.1:1");

describe("adopt", () => {
  it("keeps ids, strengths and kinds, trusts the bank to hold them, and notes the server they are on", async () => {
    const reply = await adopt();
    expect([reply.status, reply.body]).toEqual([200, answer()]);
    expect(entries()[1]).toEqual({
      id: "a2", store: "company", text: "the a2 fact", kind: "log", writer_kind: "import", writer: "old-agent",
      created_at: "2025-03-01T09:00:00.000Z", strength_base: 0.4, recall_count: 3, archived_reason: null, index_ref: "a2", index_state: "indexed",
    });
    expect(storeRow("company")).toEqual({ namespace: BANK, indexed_on: await serverKeyNow() });
    expect(jobs()).toEqual([]);
    const read = await w.person("GET", "/api/memory/entries/a2");
    expect(read.body.entry).toMatchObject({ id: "a2", writer: { kind: "import", id: "old-agent" }, indexed: true });
    expect(read.body.history).toEqual([expect.objectContaining({ action: "adopt", store: "company" })]);
  });

  it("answers when an adopted entry was last used, or that it never has been", async () => {
    await adopt({ entries: [row("used", { recallCount: 2, lastRecalledAt: "2025-05-04T03:02:01+01:00" }), row("unused")] });
    const lastUsed = async (id: string) => (await w.person("GET", `/api/memory/entries/${id}`)).body.entry.lastUsedAt;
    expect([await lastUsed("used"), await lastUsed("unused")]).toEqual(["2025-05-04T02:02:01.000Z", null]);
    // It is history only: strength counts from the adoption.
    expect((await w.person("GET", "/api/memory/entries/used")).body.entry.strength).toBeCloseTo(1, 3);
  });

  it("sends nothing to the backend when the gateway next starts", async () => {
    await adopt();
    const backend = new InMemoryBackend();
    const { startMemoryRuntime } = await import("../runtime.js");
    const runtime = startMemoryRuntime({ getConfig: () => w.h.context.getConfig(), createBackend: () => backend });
    await runtime.settle();
    runtime.tick();
    await runtime.settle();
    await runtime.stop();
    expect(backend.calls.map((call) => call.method)).toEqual(["check"]);
    expect(jobs()).toEqual([]);
  });

  it("ends the same when cut in half and repeated as when run through", async () => {
    await adopt();
    const through = entries();
    w.reset();
    await adopt({ entries: rows.slice(0, 1) });
    const after = storeRow("company");
    w.h.db.prepare("UPDATE memory_stores SET indexed_on = 'since moved' WHERE id = 'company'").run();
    expect((await adopt()).body).toEqual(answer({ adopted: 2, skipped: 1 }));
    expect(entries()).toEqual(through);
    // A later batch leaves the server alone.
    expect(storeRow("company")).toEqual({ ...after, indexed_on: "since moved" });
    expect((await adopt()).body).toEqual(answer({ adopted: 0, skipped: 3 }));
  });

  it("says what a dry run would do, the fading ones included, and writes nothing", async () => {
    const reply = await adopt({ dryRun: true, entries: [...rows, row("low", { strength: 0.01 }), row("old", { strength: 0.01, archived: true }), row("a1")] });
    expect(reply.body).toEqual(answer({ adopted: 5, skipped: 1, fading: 1 }));
    expect([entries(), storeRow("company")]).toEqual([[], undefined]);
  });

  it("takes archived rows as archived, with no copy to look for", async () => {
    await adopt({ entries: [row("gone", { archived: true, archivedAt: "2025-04-01" })] });
    expect(entries()[0]).toMatchObject({ archived_reason: "import", index_ref: null, index_state: "none" });
    expect(w.h.db.prepare("SELECT archived_at FROM memory_entries").pluck().get()).toBe("2025-04-01T00:00:00.000Z");
  });

  it("reports each bad row by its place and reason, and keeps the rest of the batch", async () => {
    const bad: Array<[unknown, string]> = [
      [row("../x"), "id"], [row(""), "id"], [{ id: "b1" }, "text is required"], [row("b2", { text: "x".repeat(4001) }), "4,000"],
      [row("b3", { kind: "note" }), "kind"], [row("b4", { strength: 1.5 }), "strength"], [row("b5", { strength: "1" }), "strength"],
      [row("b6", { recallCount: -1 }), "recallCount"], [row("b7", { createdAt: "2026-02-30" }), "createdAt"],
      [row("b8", { createdAt: "2026-02-01T10:00:00" }), "createdAt"], [row("b9", { archived: "yes" }), "archived"],
      [row("c1", { archivedAt: "2025-01-01" }), "not archived"], [row("c2", { writer: "two\nlines" }), "writer"], ["a string", "not an object"],
    ];
    const reply = await adopt({ entries: [row("good"), ...bad.map(([value]) => value), row("good2", { writer: null, strength: null })] });
    expect(reply.body).toMatchObject({ adopted: 2, skipped: 0 });
    expect(reply.body.rejected).toEqual(bad.map(([, reason], index) => ({ line: index + 2, reason: expect.stringContaining(reason) })));
    expect(entries().map((entry) => entry.id)).toEqual(["good", "good2"]);
  });

  it("does not bring back an entry deleted for good", async () => {
    await adopt();
    w.h.db.prepare("DELETE FROM memory_entries WHERE id = 'a2'").run();
    w.h.db.prepare("INSERT INTO memory_activity (ref, at, action, entry_id, store) VALUES ('mac_gone', '2026-01-01', 'delete', 'a2', 'company')").run();
    expect((await adopt()).body).toEqual(answer({ adopted: 0, skipped: 3 }));
    expect(entries().map((entry) => entry.id)).toEqual(["a1", "a3"]);
  });

  it("refuses an id that means an entry of another store, and skips one it adopted that has moved since", async () => {
    await adopt({ entries: [row("a1")] });
    w.h.db.prepare("UPDATE memory_entries SET store = 'board:platform', index_ref = NULL WHERE id = 'a1'").run();
    expect((await adopt({ entries: [row("a1")] })).body).toEqual(answer({ adopted: 0, skipped: 1 }));
    const other = await adopt({ store: "support", namespace: "another-bank", entries: [row("a1")] });
    expect(other.body).toMatchObject({ adopted: 0, rejected: [{ line: 1, reason: "this id belongs to an entry in another store" }] });
    // Nothing adoptable, so the store is not given the namespace.
    expect(storeRow("board:support")).toBeUndefined();
  });

  it("holds a store to one namespace, and a namespace to one store", async () => {
    await adopt();
    const second = await adopt({ namespace: "another-bank" });
    expect([second.status, second.body.code]).toEqual([409, "namespace_in_use"]);
    const taken = await adopt({ store: "support" });
    expect([taken.status, taken.body.code]).toEqual([409, "namespace_in_use"]);
  });

  it("moves what a store already in use holds into the bank's namespace", async () => {
    const { session } = await w.working("support-agent", "support");
    const own = await w.write(session.id, "written before", { store: "company" });
    const old = storeRow("company")!.namespace;
    w.h.db.prepare("UPDATE memory_entries SET index_ref = 'ref-old', index_state = 'indexed'").run();
    w.h.db.prepare("DELETE FROM memory_index_jobs").run();
    await adopt();
    expect(storeRow("company")!.namespace).toBe(BANK);
    expect(jobs()).toEqual([{ entry_id: own, op: "put", ref: null, namespace: null }, { entry_id: own, op: "delete", ref: "ref-old", namespace: old }]);
    expect(w.h.db.prepare("SELECT index_ref, index_state FROM memory_entries WHERE id = ?").get(own)).toEqual({ index_ref: null, index_state: "pending" });
  });

  it("refuses a private board's store by name, an unknown store, and an archived department's", async () => {
    await hide("vault");
    for (const store of ["vault", "board:vault", "no-such", "personal"]) {
      const reply = await adopt({ store });
      expect([reply.status, reply.body.code]).toEqual([403, "store_not_available"]);
    }
    const { setDepartmentArchived } = await import("../../work-items/department-archive.js");
    setDepartmentArchived(w.h.db, "platform", true, "Test");
    const closed = await adopt({ store: "platform", namespace: "platform-bank" });
    expect([closed.status, closed.body.code]).toEqual([409, "store_closed"]);
    setDepartmentArchived(w.h.db, "platform", false, "Test");
    expect(entries()).toEqual([]);
  });

  it("takes a full batch of the longest entries", async () => {
    const full = Array.from({ length: 500 }, (_, index) => row(`big-${index}`, { text: "é".repeat(4000) }));
    expect((await adopt({ entries: full })).body).toEqual(answer({ adopted: 500 }));
  }, 30_000);

  it("refuses a body that asks badly", async () => {
    for (const over of [{ entries: "no" }, { entries: Array.from({ length: 501 }, () => row("x")) }, { namespace: "" }, { namespace: " x" },
      { namespace: undefined }, { store: undefined }, { dryRun: "yes" }]) {
      const reply = await adopt(over);
      expect([reply.status, reply.body.code]).toEqual([400, "bad_request"]);
    }
  });
});

describe("reindex", () => {
  it("queues what is indexed, in one store or all of them, and nothing twice", async () => {
    await adopt();
    await adopt({ store: "support", namespace: "support-bank", entries: [row("s1"), row("s2", { archived: true })] });
    const one = await reindex({ store: "support" });
    expect([one.status, one.body]).toEqual([200, { stores: 1, queued: 1 }]);
    const all = await reindex();
    expect(all.body).toEqual({ stores: 2, queued: 3 });
    expect((await reindex()).body).toEqual({ stores: 2, queued: 0 });
    expect(jobs().map((job) => job.entry_id).sort()).toEqual(["a1", "a2", "a3", "s1"]);
  });

  it("indexes a private board's store again under all without counting it, and refuses it by name", async () => {
    await adopt({ store: "vault", namespace: "vault-bank", entries: [row("v1")] });
    await adopt();
    (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, "vault", { personalOwner: "user:somebody" });
    expect((await reindex()).body).toEqual({ stores: 1, queued: 3 });
    // A server that lost its data lost this store's too.
    expect(jobs().map((job) => job.entry_id).sort()).toEqual(["a1", "a2", "a3", "v1"]);
    const named = await reindex({ store: "vault" });
    expect([named.status, named.body.code]).toEqual([403, "store_not_available"]);
  });
});

describe("who may adopt and reindex", () => {
  it.each(["adopt", "reindex"])("refuses %s to a session and to the bare token, and records the session's", async (route) => {
    const { session } = await w.working("support-agent", "support");
    const asSession = await w.as(session.id, "POST", `/api/memory/${route}`, body());
    expect([asSession.status, asSession.body.code]).toEqual([403, "not_allowed"]);
    const bare = await w.bare("POST", `/api/memory/${route}`, body());
    expect([bare.status, bare.body.code]).toEqual([403, "identify_session"]);
    expect(w.refusals()).toEqual([expect.objectContaining({ store: "board:support", rule: "not_allowed" })]);
    expect(entries()).toEqual([]);
  });

  it("gives a session no room for a large body", async () => {
    const { session } = await w.working("support-agent", "support");
    const big = body({ entries: [row("big", { text: "x".repeat(100_000) })] });
    const reply = await w.as(session.id, "POST", "/api/memory/adopt", big);
    expect(reply.status).toBe(413);
  });

  it("serves a paired browser with no account", async () => {
    const { pairBrowser } = await import("../../accounts/__tests__/operator-world.js");
    const reply = await w.h.request("POST", "/api/memory/adopt", { cookie: await pairBrowser(w.h), body: body() });
    expect(reply.status).toBe(200);
  });

  it("answers 404 while memory is off", async () => {
    const config = w.h.context.config;
    const memory = config.memory;
    delete config.memory;
    try {
      expect((await adopt()).status).toBe(404);
      expect((await reindex()).status).toBe(404);
    } finally {
      config.memory = memory;
    }
  });
});
