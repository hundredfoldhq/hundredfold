/**
 * `POST /api/memory/moves`: what a dry run, a filter and a list of ids take, what a private store asks first, and a run
 * cut short finished by sending it again. All names are invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryChange } from "../live.js";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";

let w: MemoryWorld;
let p: PrivateWorld;
let service: import("../service.js").MemoryService;
let frames: MemoryChange[];

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
  service = (await import("../runtime.js")).memoryService();
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(async () => {
  w.reset();
  w.h.db.exec("DELETE FROM memory_suggestions; DELETE FROM memory_checks; DELETE FROM department_archives");
  frames = [];
  (await import("../live.js")).setMemoryEmitter((change) => frames.push(change));
});

const PERSON = { kind: "person" as const, id: "@operator" };

/** Written past every gate, so a test can stock a store nobody may write to from here. */
const put = (store: string, text: string, extra: Record<string, unknown> = {}): string =>
  service.write({ stores: [store], store, text, by: { ...PERSON, ...extra } }).id;

const moves = (body: Record<string, unknown>) => w.person("POST", "/api/memory/moves", { dryRun: false, ...body });
const row = (id: string) => w.h.db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(id) as Record<string, unknown>;
const storesOf = (ids: string[]) => ids.map((id) => row(id).store);
const everything = () => ["memory_entries", "memory_activity", "memory_index_jobs", "memory_stores", "session_private_marks"]
  .map((table) => w.h.db.prepare(`SELECT * FROM ${table}`).all());
const moveLines = (id: string) => w.h.db.prepare("SELECT store, target FROM memory_activity WHERE action = 'move' AND entry_id = ? ORDER BY id").all(id);

describe("a move of pinned entries", () => {
  it("takes the pin off each that had one, with a line for that alone", async () => {
    const ids = [put("company", "rota for the support desk"), put("company", "rota for the kitchen")];
    await w.person("PUT", `/api/memory/entries/${ids[0]}/pin`, { pinned: true });
    const reply = await w.person("POST", "/api/memory/moves", { to: "support", ids, dryRun: false });
    expect(reply.body).toMatchObject({ moved: 2 });
    expect(ids.map((id) => [row(id).store, row(id).pinned_at])).toEqual([["board:support", null], ["board:support", null]]);
    expect(w.h.db.prepare("SELECT entry_id, store FROM memory_activity WHERE action = 'unpin'").all()).toEqual([{ entry_id: ids[0], store: "company" }]);
  });
});

describe("a dry run", () => {
  it("answers what would move and changes nothing", async () => {
    const ids = [put("company", "rota for the support desk"), put("company", "rota for the kitchen")];
    frames = [];
    const before = everything();
    const reply = await w.person("POST", "/api/memory/moves", { to: "support", ids: [...ids, "mem_000000000000"], dryRun: true });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body).toMatchObject({ matched: 2, moved: 0, skipped: [{ id: "mem_000000000000", reason: "not_found" }] });
    expect(reply.body.sample.map((entry: { id: string }) => entry.id)).toEqual(ids);
    expect(Object.keys(reply.body).sort()).toEqual(["matched", "moved", "sample", "skipped"]);
    expect(everything()).toEqual(before);
    expect(frames).toEqual([]);
  });

  it("samples at most 20", async () => {
    for (let at = 0; at < 25; at += 1) put("company", `fact ${at}`);
    const reply = await w.person("POST", "/api/memory/moves", { to: "support", filter: { store: "company" }, dryRun: true });
    expect([reply.body.matched, reply.body.sample.length]).toEqual([25, 20]);
  });
});

describe("another person's private store", () => {
  it("answers as an id there is none of, and is neither matched nor sampled", async () => {
    const hidden = put("board:vault", "heron rota");
    const open = put("company", "heron rota");
    p.hideFromAll("vault");
    for (const dryRun of [true, false]) {
      const reply = await moves({ to: "support", ids: [hidden, "mem_000000000000"], dryRun });
      expect(reply.body).toEqual({
        matched: 0, moved: 0, sample: [],
        skipped: [{ id: hidden, reason: "not_found" }, { id: "mem_000000000000", reason: "not_found" }],
      });
    }
    const filtered = await moves({ to: "platform", filter: { q: "heron" } });
    expect([filtered.body.matched, filtered.body.moved, filtered.body.sample.map((entry: { id: string }) => entry.id)]).toEqual([1, 1, [open]]);
    expect(row(hidden).store).toBe("board:vault");
    const named = await moves({ to: "platform", filter: { store: "vault" } });
    const made = await moves({ to: "platform", filter: { store: "no-such" } });
    expect([named.status, named.body]).toEqual([403, made.body]);
    expect([(await moves({ to: "vault", ids: [open] })).body]).toEqual([(await moves({ to: "no-such", ids: [open] })).body]);
  });
});

describe("a filter", () => {
  it("takes the entries holding every word, and no near one", async () => {
    const both = put("company", "The heron rota is on the wall");
    const one = put("company", "The heron is on the wall");
    const reply = await moves({ to: "support", filter: { q: "rota HERON" } });
    expect([reply.body.matched, reply.body.moved]).toEqual([1, 1]);
    expect(storesOf([both, one])).toEqual(["board:support", "company"]);
    // A query with no word in it takes nothing, not everything.
    expect((await moves({ to: "support", filter: { q: "—!" } })).body.matched).toBe(0);
  });

  it("takes archived entries too unless told otherwise, and keeps them archived", async () => {
    const live = put("company", "live fact");
    const gone = put("company", "archived fact");
    service.archive({ stores: ["company"], id: gone, version: 1, by: PERSON });
    expect((await moves({ to: "support", filter: { store: "company", archived: false }, dryRun: true })).body.sample.map((e: { id: string }) => e.id)).toEqual([live]);
    expect((await moves({ to: "support", filter: { store: "company", archived: true }, dryRun: true })).body.sample.map((e: { id: string }) => e.id)).toEqual([gone]);
    expect((await moves({ to: "support", filter: { store: "company" } })).body).toMatchObject({ matched: 2, moved: 2 });
    expect([row(gone).store, row(gone).moved_from, row(gone).index_state]).toEqual(["board:support", "company", "none"]);
    const restored = service.restore({ stores: ["board:support"], id: gone, version: row(gone).version as number, by: PERSON });
    expect(restored.store).toBe("board:support");
  });

  it("narrows by writer, kind and date, and never takes what is in the target already", async () => {
    const mine = put("company", "by the agent", { kind: "employee", id: "support-agent" });
    const old = put("company", "an old one");
    const there = put("board:support", "there already");
    w.h.db.prepare("UPDATE memory_entries SET created_at = '2020-03-04T00:00:00.000Z' WHERE id = ?").run(old);
    expect((await moves({ to: "support", filter: { writer: "support-agent" }, dryRun: true })).body.sample.map((e: { id: string }) => e.id)).toEqual([mine]);
    expect((await moves({ to: "support", filter: { to: "2020-03-04" }, dryRun: true })).body.sample.map((e: { id: string }) => e.id)).toEqual([old]);
    expect((await moves({ to: "support", filter: { from: "2021-01-01" }, dryRun: true })).body.sample.map((e: { id: string }) => e.id)).toEqual([mine]);
    expect((await moves({ to: "support", filter: { kind: "log" }, dryRun: true })).body.matched).toBe(0);
    expect((await moves({ to: "support", ids: [there] })).body).toMatchObject({ matched: 0, skipped: [{ id: there, reason: "already_there" }] });
  });

  it("refuses a request that does not say plainly what to move", async () => {
    put("company", "a fact");
    for (const body of [
      { to: "support" }, { to: "support", ids: ["a"], filter: { store: "company" } }, { to: "support", filter: {} },
      { to: "support", filter: { stores: "company" } }, { to: "support", ids: [] }, { to: "support", ids: Array.from({ length: 5001 }, (_, at) => `m${at}`) },
      { ids: ["a"] }, { to: "support", filter: { archived: "yes" } }, { to: "support", filter: { from: "soon" } },
    ]) {
      const reply = await moves(body);
      expect([body.filter ?? body.ids?.length, reply.status, reply.body.code]).toEqual([body.filter ?? body.ids?.length, 400, "bad_request"]);
    }
    expect((await w.person("POST", "/api/memory/moves", { to: "support", ids: ["a"] })).body.error).toBe("dryRun is required");
  });
});

describe("a bulk move", () => {
  it("is the operator's", async () => {
    const id = put("company", "a fact");
    const { session } = await w.working("support-agent", "support");
    expect((await w.as(session.id, "POST", "/api/memory/moves", { to: "support", ids: [id], dryRun: false })).body.code).toBe("not_allowed");
    expect((await w.bare("POST", "/api/memory/moves", { to: "support", ids: [id], dryRun: false })).body.code).toBe("identify_session");
    const owner = await w.h.join("bulk-owner@example.test", "owner", "support", "Bo");
    expect((await w.h.as(owner, "POST", "/api/member/memory/moves", { to: "support", ids: [id], dryRun: false })).status).not.toBe(200);
    expect(row(id).store).toBe("company");
  });

  it("writes a move's two lines for each entry, queues it to be indexed again, and announces once for each store", async () => {
    const ids = [put("company", "first"), put("company", "second")];
    w.h.db.exec("DELETE FROM memory_index_jobs");
    w.h.db.prepare("UPDATE memory_entries SET index_ref = id || '-ref', index_state = 'indexed'").run();
    frames = [];
    expect((await moves({ to: "support", ids })).body).toMatchObject({ matched: 2, moved: 2, skipped: [] });
    for (const id of ids) {
      expect(moveLines(id)).toEqual([{ store: "company", target: "board:support" }, { store: "board:support", target: "company" }]);
      expect(row(id).moved_from).toBe("company");
    }
    expect(w.h.db.prepare("SELECT op, count(*) AS jobs FROM memory_index_jobs GROUP BY op ORDER BY op").all())
      .toEqual([{ op: "delete", jobs: 2 }, { op: "put", jobs: 2 }]);
    expect(frames.map(({ action, id, store }) => [action, id, store]).sort())
      .toEqual([["moved", null, "board:support"], ["moved", null, "company"]]);
  });

  it("is refused into an archived department's store, dry run included", async () => {
    const id = put("company", "a fact");
    (await import("../../work-items/store.js")).ensureDepartmentRegistered("platform");
    w.h.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-01T00:00:00.000Z')").run();
    for (const dryRun of [true, false]) {
      const reply = await moves({ to: "platform", ids: [id], dryRun });
      expect([reply.status, reply.body.code]).toEqual([409, "store_closed"]);
    }
  });

  describe("out of a private store", () => {
    it("says who would read it on a dry run, asks to be confirmed, and then moves", async () => {
      const hidden = put("board:vault", "vault fact");
      p.hide("vault");
      const dry = await moves({ to: "company", ids: [hidden], dryRun: true });
      expect(dry.body.readers).toContain("olive");
      const before = everything();
      const asked = await moves({ to: "company", ids: [hidden] });
      expect([asked.status, asked.body.code, asked.body.readers]).toEqual([409, "confirm_move", dry.body.readers]);
      expect(everything()).toEqual(before);
      expect((await moves({ to: "company", ids: [hidden], confirm: true })).body).toMatchObject({ moved: 1 });
      expect(row(hidden).store).toBe("company");
    });
  });
});

describe("a run cut short", () => {
  const stock = () => Array.from({ length: 250 }, (_, at) => put("company", `fact number ${at}`));

  it.each([
    ["by filter", () => ({ filter: { store: "company" } })],
    ["by id", (ids: string[]) => ({ ids })],
  ])("is finished by the same call, %s, which moves nothing twice", async (_how, body) => {
    const ids = stock();
    const real = service.moveMany;
    let batches = 0;
    const cut = vi.spyOn(service, "moveMany").mockImplementation((input) => {
      if ((batches += 1) === 2) throw new Error("the process was stopped");
      return real(input);
    });
    expect((await moves({ to: "support", ...body(ids) })).status).toBe(500);
    cut.mockRestore();
    expect(new Set(storesOf(ids))).toEqual(new Set(["company", "board:support"]));

    const again = await moves({ to: "support", ...body(ids) });
    expect([again.status, again.body.moved, again.body.matched]).toEqual([200, 225, 225]);
    expect(new Set(storesOf(ids))).toEqual(new Set(["board:support"]));
    for (const id of ids) expect([row(id).version, moveLines(id).length]).toEqual([2, 2]);
  });

  it("asks again between batches what may be moved", async () => {
    const ids = stock();
    const real = service.moveMany;
    const spy = vi.spyOn(service, "moveMany").mockImplementationOnce((input) => {
      const touched = real(input);
      // The source becomes somebody else's private store while the run is under way.
      p.hideFromAll("vault");
      w.h.db.prepare("UPDATE memory_entries SET store = 'board:vault' WHERE store = 'company'").run();
      return touched;
    });
    const reply = await moves({ to: "support", ids });
    spy.mockRestore();
    expect(reply.body.moved).toBe(25);
    expect(reply.body.skipped).toHaveLength(225);
    expect(new Set(reply.body.skipped.map((skip: { reason: string }) => skip.reason))).toEqual(new Set(["not_found"]));
  });
});

describe("a target lost while a run is under way", () => {
  it.each([
    ["is hidden from the caller", () => p.hideFromAll("support"), "store_not_available"],
    ["has its department archived", () => {
      w.h.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('support', '2027-01-01T00:00:00.000Z')").run();
    }, "store_closed"],
  ])("takes no more once it %s", async (_how, lose, reason) => {
    const ids = Array.from({ length: 60 }, (_, at) => put("company", `fact number ${at}`));
    (await import("../../work-items/store.js")).ensureDepartmentRegistered("support");
    const real = service.moveMany;
    const spy = vi.spyOn(service, "moveMany").mockImplementationOnce((input) => {
      const touched = real(input);
      lose();
      return touched;
    });
    const reply = await moves({ to: "support", ids });
    spy.mockRestore();
    expect([reply.status, reply.body.moved]).toEqual([200, 25]);
    expect(reply.body.skipped).toHaveLength(35);
    expect(new Set(reply.body.skipped.map((skip: { reason: string }) => skip.reason))).toEqual(new Set([reason]));
    expect(storesOf(ids).filter((store) => store === "company")).toHaveLength(35);
  });
});

describe("with memory off", () => {
  it("is not there", async () => {
    const config = w.h.context.config;
    const memory = config.memory;
    config.memory = { ...memory!, enabled: false };
    try {
      expect((await moves({ to: "support", ids: ["a"] })).status).toBe(404);
    } finally {
      config.memory = memory;
    }
  });
});
