/** The page's search beside an index that ranks and does not cut off, and what changes while the index is asked. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
afterEach(() => backend.releaseAll());
afterAll(async () => {
  await runtime?.stop();
  await w?.h.close();
});
beforeEach(async () => {
  await runtime?.stop();
  w.reset();
  const { startMemoryRuntime } = await import("../runtime.js");
  const stepped = await import("./stepped-backend.js");
  backend = new stepped.SteppedBackend();
  runtime = startMemoryRuntime({ getConfig: () => w.h.context.config, createBackend: () => backend });
  await runtime.settle();
});

const search = async (q: string, extra = "") => (await w.person("GET", `/api/memory/entries?store=support&q=${encodeURIComponent(q)}${extra}`)).body;

/** An entry already indexed, without the cost of writing and indexing hundreds. */
function indexed(id: string, text: string): void {
  const at = new Date().toISOString();
  w.h.db.prepare(`INSERT INTO memory_entries (id, store, text, kind, writer_kind, deposited, created_at, updated_at, version,
      strength_base, strength_at, recall_count, index_state, index_ref) VALUES (?, 'board:support', ?, 'fact', 'person', 0, ?, ?, 1, 1, ?, 0, 'indexed', ?)`)
    .run(id, text, at, at, at, `ref-of-${id}`);
}

/** The index answers these entries, best first, whatever it is asked. */
function answers(ids: readonly string[]): void {
  backend.search = async (_namespace: string, _query: string, limit: number) =>
    ids.slice(0, limit).map((id, rank) => ({ ref: `ref-of-${id}`, entryId: id, score: 1 - rank / 1000 }));
}

const found = (body: { entries: Array<{ id: string }> }) => body.entries.map((entry) => entry.id);

describe("a search over many indexed entries", () => {
  /** A store the index has more neighbours in than a search may answer. */
  async function neighbours(): Promise<string[]> {
    await p.add("board:support", "the first of the store");
    const ids = Array.from({ length: 220 }, (_, i) => `mem_near${i}`);
    w.h.db.transaction(() => { for (const id of ids) indexed(id, `unrelated note ${id}`); })();
    return ids;
  }

  it("puts the entry holding the word first, wherever the index ranks it, and when it leaves it out", async () => {
    const near = await neighbours();
    indexed("mem_word", "zx4471 ticket code");
    for (const ranked of [[...near, "mem_word"], near]) {
      answers(ranked);
      const body = await search("zx4471", "&limit=5");
      expect([found(body)[0], body.entries.length, body.total, body.degraded]).toEqual(["mem_word", 5, 200, false]);
    }
    for (const sort of ["newest", "strength"]) expect(found(await search("zx4471", `&limit=200&sort=${sort}`))).toContain("mem_word");
  });

  it("orders those holding every word as the index does, and keeps room for those holding some", async () => {
    const near = await neighbours();
    indexed("mem_both", "release window on friday");
    indexed("mem_other", "friday release window again");
    indexed("mem_one", "only friday here");
    answers([...near.slice(0, 100), "mem_other", "mem_both", ...near.slice(100)]);
    const body = await search("release friday", "&limit=8");
    expect(found(body).slice(0, 2)).toEqual(["mem_other", "mem_both"]);
    expect(found(body)).toContain("mem_one");
    expect(found(body)).toHaveLength(8);
    expect(found(await search("release friday", "&limit=1"))).toEqual(["mem_other"]);
  });
});

describe("what changes while the index is asked", () => {
  it("is judged as it stands when the answer comes, a Todo's board turned private among it", async () => {
    const todo = w.todo("vault");
    const id = await p.add("board:support", "heron from a task");
    p.set(id, { todo_id: todo });
    expect((await search("heron")).entries[0].todoId).toBe(todo);
    const held = backend.hold("search");
    const reply = search("heron");
    for (let pass = 0; pass < 200 && held.arrived() === 0; pass += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(held.arrived()).toBe(1);
    (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, "vault", { personalOwner: "user:somebody" });
    held.release();
    const body = await reply;
    expect([found(body), body.entries[0].todoId]).toEqual([[id], null]);
  });
});

describe("a search of more stores than are asked at once", () => {
  const stores = Array.from({ length: 11 }, (_, at) => `board:team-${at}` as const);

  /** Search them all against an index that counts the calls it has in hand, and fails the one for `failing`. */
  async function searchAll(failing?: string) {
    const { searchIndex } = await import("../index-search.js");
    const { ensureStore } = await import("../stores.js");
    for (const store of stores) ensureStore(w.h.db, store, new Date());
    const asked: string[] = [];
    let inHand = 0;
    let most = 0;
    backend.search = async (namespace: string) => {
      asked.push(namespace);
      most = Math.max(most, ++inHand);
      await new Promise((resolve) => setImmediate(resolve));
      inHand -= 1;
      if (failing !== undefined && namespace.endsWith(failing)) throw new Error("the index is down");
      return [{ ref: namespace, score: 1 }];
    };
    const hits = await searchIndex(w.h.db, backend, { stores, query: "heron", limit: 5 });
    // Whatever was in hand has answered by now, so that no call is begun after the count is read.
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    return { hits, asked, most };
  }

  it("asks about four at a time, and about every one", async () => {
    const { hits, asked, most } = await searchAll();
    expect([most, asked.length, hits?.length]).toEqual([4, stores.length, stores.length]);
    expect(hits!.map((hit) => hit.namespace)).toEqual(asked);
  });

  it("asks about no more once one has failed", async () => {
    const { hits, asked } = await searchAll("board:team-1");
    expect(hits).toBeNull();
    // The four first, and whichever was begun as one of them answered ahead of the failure.
    expect(asked.length).toBeLessThanOrEqual(5);
  });

  it("gives up on them together when the time for one search is up, and begins no more", async () => {
    const { searchIndex, SEARCH_TIME_MS } = await import("../index-search.js");
    const { ensureStore } = await import("../stores.js");
    // More than are asked before the time is up, so that some are left to begin.
    const many = Array.from({ length: 20 }, (_, at) => `board:team-${at}` as const);
    for (const store of many) ensureStore(w.h.db, store, new Date());
    const each = SEARCH_TIME_MS * 0.4;
    let asked = 0;
    // Each answers well within the time, and all of them together do not.
    backend.search = async () => {
      asked += 1;
      await new Promise((resolve) => setTimeout(resolve, each));
      return [];
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const soon = searchIndex(w.h.db, backend, { stores: many.slice(0, 8), query: "heron", limit: 5 });
      await vi.advanceTimersByTimeAsync(each * 2);
      expect([await soon, asked, vi.getTimerCount()]).toEqual([[], 8, 0]);

      asked = 0;
      let hits: unknown = "waiting";
      void searchIndex(w.h.db, backend, { stores: many, query: "heron", limit: 5 }).then((answer) => (hits = answer));
      await vi.advanceTimersByTimeAsync(SEARCH_TIME_MS - 1);
      expect(hits).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1);
      expect(hits).toBeNull();
      expect(asked).toBe(12);
      await vi.advanceTimersByTimeAsync(SEARCH_TIME_MS);
      expect(asked).toBe(12);
    } finally {
      vi.useRealTimers();
    }
  });
});
