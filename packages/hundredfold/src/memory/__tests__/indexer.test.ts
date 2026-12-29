/** The outbox runner: one test for each rule under "Order" in data-model.md, and a crash at each step. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../shared/logger.js";
import { findEntry } from "../entries.js";
import { Indexer } from "../indexer.js";
import { queueDelete, queuePut } from "../outbox.js";
import { followServerInAll, reindexStore } from "../reindex.js";
import { agent, platform, setup, stores, support, type Harness } from "./harness.js";
import { SteppedBackend } from "./stepped-backend.js";

let h: Harness;
let backend: SteppedBackend;
let indexer: Indexer;
let server: string;

const newIndexer = (): Indexer =>
  new Indexer({ backend: () => (backend.state === "ok" ? { backend, server } : null), now: h.clock.now });

/** Let everything that can happen without being released happen. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function run(): Promise<void> {
  indexer.pump();
  await indexer.settle();
}

const write = (text: string, store = support) => h.service.write({ stores: [...stores, platform], store, text, by: agent }).id;
const row = (id: string) => findEntry(h.db, id)!;
const change = (id: string) => ({ stores: [...stores, platform], id, version: row(id).version, by: agent });
const edit = (id: string, text: string) => h.service.edit({ ...change(id), text });
const archive = (id: string) => h.service.archive(change(id));
const restore = (id: string) => h.service.restore(change(id));
const move = (id: string, to: string) => h.service.move({ ...change(id), to });
/** Every copy the backend holds, as `namespace: text`. */
const copies = () => [...backend.copies.values()].map((copy) => `${copy.namespace}: ${copy.text}`).sort();
const copyOf = (id: string) => `${h.namespace(row(id).store)}: ${row(id).text}`;

async function indexed(text: string, store = support): Promise<string> {
  const id = write(text, store);
  await run();
  return id;
}

/** The entry is in the backend once, under the ref its row holds, and nothing is waiting. */
function expectSettled(id: string): void {
  expect(h.jobs()).toEqual([]);
  expect(row(id).index_state).toBe("indexed");
  expect([...backend.copies.keys()]).toContain(row(id).index_ref);
  expect(copies()).toEqual([copyOf(id)]);
}

beforeEach(async () => {
  backend = new SteppedBackend();
  h = await setup(backend);
  h.db.exec("DELETE FROM memory_activity");
  server = "server-a";
  indexer = newIndexer();
  vi.restoreAllMocks();
});

describe("order", () => {
  it("adds a written entry to its store's namespace and records the ref", async () => {
    const id = await indexed("blue door");
    expectSettled(id);
  });

  it("runs one job of an entry at a time, oldest first", async () => {
    const id = await indexed("blue door");
    archive(id);
    restore(id);
    const removing = backend.hold("remove");
    const putting = backend.hold("put");
    indexer.pump();
    await flush();
    expect([removing.arrived(), putting.arrived()]).toEqual([1, 0]);
    removing.release();
    await flush();
    expect(putting.arrived()).toBe(1);
    putting.release();
    await indexer.settle();
    expectSettled(id);
  });

  it("holds back only the later jobs of the entry that is backing off", async () => {
    const stuck = await indexed("blue door");
    const other = await indexed("red door");
    archive(stuck);
    restore(stuck);
    edit(other, "green door");
    backend.failing.add("remove");
    await run();
    expect(h.jobs().map((job) => [job.entry_id, job.op])).toEqual([[stuck, "delete"], [stuck, "put"]]);
    expect(copies()).toContain(`${h.namespace(support)}: green door`);
    expect(row(stuck).index_ref).toBeNull();
    backend.failing.clear();
    await run();
    expect(h.jobs()).toHaveLength(2);
    h.clock.advance(2_000);
    await run();
    expect(h.jobs()).toEqual([]);
    expect(copies()).toEqual([copyOf(other), copyOf(stuck)].sort());
  });

  it("has four entries in progress at once, and starts the next as one ends", async () => {
    for (let i = 0; i < 6; i += 1) write(`door ${i}`);
    const putting = backend.hold("put");
    indexer.pump();
    indexer.pump();
    await flush();
    expect(putting.arrived()).toBe(4);
    putting.releaseOne();
    await flush();
    expect(putting.arrived()).toBe(5);
    putting.release();
    await indexer.settle();
    expect(copies()).toHaveLength(6);
    expect(h.jobs()).toEqual([]);
  });

  it("backs off from 2 s, doubling to 5 min, and keeps no text of the failure", async () => {
    const warn = vi.spyOn(logger, "warn");
    const id = write("secret door code");
    backend.failing.add("put");
    const waits: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      await run();
      const job = h.db.prepare("SELECT attempts, next_at, last_error FROM memory_index_jobs").get() as
        { attempts: number; next_at: string; last_error: string };
      expect(job.attempts).toBe(attempt + 1);
      expect(job.last_error).toBe("Error");
      const wait = Date.parse(job.next_at) - h.clock.now().getTime();
      waits.push(wait / 1000);
      h.clock.advance(wait - 1);
      await run();
      expect(backend.calls).toEqual([]);
      h.clock.advance(1);
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300]);
    const queuedAt = () => h.db.prepare("SELECT created_at FROM memory_index_jobs").pluck().get();
    const first = queuedAt();
    indexer.release();
    expect([first, queuedAt()]).toEqual([row(id).created_at, first]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    backend.failing.clear();
    await run();
    expectSettled(id);
  });

  it("takes a job set further off than the longest wait as due: the clock went back", async () => {
    const id = write("blue door");
    backend.failing.add("put");
    await run();
    backend.failing.clear();
    h.clock.advance(-3_600_000);
    await run();
    expectSettled(id);
  });

  it("starts nothing while the backend is not ok, and nothing once stopped", async () => {
    write("blue door");
    backend.state = "open";
    await run();
    backend.state = "ok";
    await indexer.stop();
    await run();
    expect(backend.calls).toEqual([]);
    expect(h.jobs()).toHaveLength(1);
  });

  it("finishes what is in progress when stopped, and records it", async () => {
    const id = write("blue door");
    write("red door");
    write("green door");
    write("white door");
    write("black door");
    const putting = backend.hold("put");
    indexer.pump();
    const stopped = indexer.stop();
    putting.release();
    await stopped;
    expect(row(id).index_state).toBe("indexed");
    expect(copies()).toHaveLength(4);
    expect(h.jobs()).toHaveLength(1);
  });
});

describe("a change while a put is in flight", () => {
  /** Run the queued put up to the point where the backend has acted, make the change, then let it record. */
  async function during(method: "put" | "replace", make: () => void): Promise<void> {
    const held = backend.hold(method, "after");
    indexer.pump();
    await flush();
    expect(held.arrived()).toBe(1);
    make();
    held.release();
    await indexer.settle();
    await run();
  }

  it("an edit: the ref is recorded and the new words are put after it", async () => {
    const id = write("blue door");
    await during("put", () => edit(id, "green door"));
    expectSettled(id);
    expect(backend.calls.map((call) => call.method)).toEqual(["put", "replace"]);
  });

  it("an edit during a replace: replaced again", async () => {
    const id = await indexed("blue door");
    edit(id, "green door");
    await during("replace", () => edit(id, "red door"));
    expectSettled(id);
  });

  it("an archive during the first put: the new copy is removed", async () => {
    const id = write("blue door");
    await during("put", () => archive(id));
    expect(copies()).toEqual([]);
    expect(row(id)).toMatchObject({ index_ref: null, index_state: "none" });
    expect(h.jobs()).toEqual([]);
  });

  it("an archive during a replace: one removal, and no copy left", async () => {
    const id = await indexed("blue door");
    edit(id, "green door");
    await during("replace", () => archive(id));
    expect(copies()).toEqual([]);
    expect(backend.calls.filter((call) => call.method === "remove")).toHaveLength(1);
    expect(h.jobs()).toEqual([]);
  });

  it("an archive and a restore during a replace: the ref queued for removal is never the row's again", async () => {
    const id = await indexed("blue door");
    const old = row(id).index_ref;
    edit(id, "green door");
    const held = backend.hold("replace", "after");
    indexer.pump();
    await flush();
    archive(id);
    restore(id);
    const removing = backend.hold("remove");
    held.release();
    await flush();
    expect(row(id).index_ref).toBeNull();
    removing.release();
    await indexer.settle();
    expect(row(id).index_ref).not.toBe(old);
    expectSettled(id);
  });

  it("a move during the first put: the copy ends in the new namespace only", async () => {
    const id = write("blue door");
    await during("put", () => move(id, platform));
    expectSettled(id);
    expect(copies()).toEqual([`${h.namespace(platform)}: blue door`]);
  });

  it("a move during a replace: the same", async () => {
    const id = await indexed("blue door");
    edit(id, "green door");
    await during("replace", () => move(id, platform));
    expectSettled(id);
  });

  it("a move and back again: one copy", async () => {
    const id = write("blue door");
    await during("put", () => {
      move(id, platform);
      move(id, support);
    });
    expectSettled(id);
  });

  it("a change of the store's namespace: put again under the new one", async () => {
    const id = write("blue door");
    // The put queued here collapses into the one in flight, so the runner has to queue its own.
    await during("put", () => {
      h.db.prepare("UPDATE memory_stores SET namespace = 'another-bank' WHERE id = ?").run(support);
      queuePut(h.db, id, h.clock.now());
    });
    expectSettled(id);
    expect(copies()).toEqual(["another-bank: blue door"]);
  });

  it("the row deleted for good: the new ref is removed", async () => {
    const id = write("blue door");
    await during("put", () => h.db.prepare("DELETE FROM memory_entries WHERE id = ?").run(id));
    expect(copies()).toEqual([]);
    expect(h.jobs()).toEqual([]);
  });

  it("an archive and a restore during the first put: one copy", async () => {
    const id = write("blue door");
    await during("put", () => {
      archive(id);
      restore(id);
    });
    expectSettled(id);
  });
});

describe("a change of server while a put is in flight", () => {
  const moved = (): void => {
    server = "server-b";
    followServerInAll(h.db, server, h.clock.now());
  };

  /** A put held after the old server has acted, so that its record comes after the change. */
  async function inFlight(): Promise<{ id: string; release: () => void }> {
    const id = write("blue door");
    const held = backend.hold("put", "after");
    indexer.pump();
    await flush();
    return { id, release: held.release };
  }

  it("is not recorded as indexed on the new one, and is put again", async () => {
    const { id, release } = await inFlight();
    moved();
    const again = backend.hold("replace");
    release();
    await flush();
    expect(row(id).index_state).toBe("pending");
    expect(h.jobs()).toMatchObject([{ entry_id: id, op: "put" }]);
    again.release();
    await indexer.settle();
    expectSettled(id);
  });

  it("is given a new copy by a new server that has none", async () => {
    const { id, release } = await inFlight();
    backend.copies.clear();
    moved();
    release();
    await indexer.settle();
    expectSettled(id);
  });

  it("is caught by the reindex when it was recorded before the change", async () => {
    const id = await indexed("blue door");
    moved();
    expect(row(id).index_state).toBe("pending");
    backend.copies.clear();
    await run();
    expectSettled(id);
  });
});

describe("a reindex asked for", () => {
  it("puts a store's entries again, on a server that lost them", async () => {
    const id = await indexed("blue door");
    const other = await indexed("red door", platform);
    backend.copies.clear();
    reindexStore(h.db, support, h.clock.now());
    await run();
    expect(copies()).toEqual([copyOf(id)]);
    expect(row(other).index_state).toBe("indexed");
  });
});

describe("a reindex asked for twice", () => {
  it("queues nothing twice before the first has run", async () => {
    await indexed("blue door");
    const moved = await indexed("red door");
    // Its put has run and the removal of its old copy still waits, so the entry's last job is a delete.
    move(moved, platform);
    const held = backend.hold("remove");
    indexer.pump();
    await flush();
    reindexStore(h.db, support, h.clock.now());
    reindexStore(h.db, platform, h.clock.now());
    const queued = h.jobs();
    reindexStore(h.db, support, h.clock.now());
    reindexStore(h.db, platform, h.clock.now());
    expect(h.jobs()).toEqual(queued);
    expect(queued.filter((job) => job.op === "put")).toHaveLength(2);
    held.release();
    await indexer.settle();
    await run();
    expect(h.jobs()).toEqual([]);
  });
});

describe("puts and removals", () => {
  it("does nothing for a put whose row is gone", async () => {
    const id = write("blue door");
    h.db.prepare("DELETE FROM memory_entries WHERE id = ?").run(id);
    await run();
    expect(backend.calls).toEqual([]);
    expect(h.jobs()).toEqual([]);
  });

  it("removes a ref whose row is gone, as after deleting for good", async () => {
    const id = await indexed("blue door");
    archive(id);
    h.db.prepare("DELETE FROM memory_entries WHERE id = ?").run(id);
    await run();
    expect(copies()).toEqual([]);
    expect(h.jobs()).toEqual([]);
  });

  it("adds the entry again when its ref is gone", async () => {
    const id = await indexed("blue door");
    backend.copies.clear();
    edit(id, "green door");
    await run();
    expectSettled(id);
  });
});

describe("a search that meets a copy no row refers to", () => {
  const recall = () => h.service.recall({ stores, query: "door" });
  const removals = () => h.jobs().filter((job) => job.op === "delete");

  it("leaves the copy being recorded", async () => {
    const id = write("blue door");
    const held = backend.hold("put", "after");
    indexer.pump();
    await flush();
    await recall();
    expect(removals()).toEqual([]);
    held.release();
    await indexer.settle();
    expectSettled(id);
    await recall();
    expect(removals()).toEqual([]);
  });

  it("removes one left under another ref, and keeps one that may be another instance's", async () => {
    const id = await indexed("blue door");
    const stale = await backend.put(h.namespace(support), id, "blue door, an older copy");
    const foreign = await backend.put(h.namespace(support), "mem_elsewhere", "another door");
    await recall();
    expect(removals()).toMatchObject([{ ref: stale }]);
    await run();
    expect([...backend.copies.keys()].sort()).toEqual([row(id).index_ref, foreign].sort());
  });

  it("removes the copy of an archived entry once no job waits for it", async () => {
    const id = await indexed("blue door");
    archive(id);
    const stale = await backend.put(h.namespace(support), id, "blue door");
    await recall();
    expect(removals().map((job) => job.ref)).not.toContain(stale);
    await run();
    await recall();
    expect(removals()).toMatchObject([{ ref: stale }]);
  });
});

describe("a crash", () => {
  /** Run up to a held call, then start a new runner over the same tables, leaving the old one there for ever. */
  async function crashAt(method: "put" | "remove", when: "before" | "after", meanwhile = (): void => {}): Promise<void> {
    const held = backend.hold(method, when);
    indexer.pump();
    await flush();
    expect(held.arrived()).toBe(1);
    meanwhile();
    // A new hold, released at once, lets later calls through and leaves the first one held.
    backend.hold(method, when).release();
    indexer = newIndexer();
    await run();
  }

  it("before the call: the job is run again", async () => {
    const id = write("blue door");
    await crashAt("put", "before");
    expectSettled(id);
  });

  it("after the backend stored it and before it was recorded: put again, and the first copy goes when a search meets it", async () => {
    const id = write("blue door");
    await crashAt("put", "after", () => expect(row(id).index_ref).toBeNull());
    expect(copies()).toHaveLength(2);
    await h.service.recall({ stores, query: "door" });
    await run();
    expectSettled(id);
  });

  it("after it was recorded: nothing is left to do", async () => {
    const id = await indexed("blue door");
    backend.calls.length = 0;
    indexer = newIndexer();
    await run();
    expect(backend.calls).toEqual([]);
    expectSettled(id);
  });

  it("after a removal and before its job was finished: removed again, which is success", async () => {
    const id = await indexed("blue door");
    archive(id);
    await crashAt("remove", "after");
    expect(backend.calls.filter((call) => call.method === "remove")).toHaveLength(2);
    expect(h.jobs()).toEqual([]);
    expect(copies()).toEqual([]);
  });

  it("removes a ref no row has, on its own", async () => {
    const ref = await backend.put("ns", "mem_1", "orphan");
    queueDelete(h.db, { entryId: null, ref, namespace: "ns" }, h.clock.now());
    await run();
    expect(copies()).toEqual([]);
  });
});
