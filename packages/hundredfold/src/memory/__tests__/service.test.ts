import { beforeEach, describe, expect, it } from "vitest";
import { MemoryError } from "../types.js";
import { agent, DAY, person, platform, setup, stores, support, type Harness } from "./harness.js";

let h: Harness;

beforeEach(async () => {
  h = await setup();
});

const write = (text = "the deploy window is on Friday") => h.service.write({ stores, store: support, text, by: agent, rule: "todo" });

const failure = (run: () => unknown): MemoryError => {
  try {
    run();
  } catch (error) {
    if (error instanceof MemoryError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
};

describe("writing", () => {
  it("records the entry, its history and its index job together", () => {
    const entry = write();
    expect(entry).toMatchObject({
      id: expect.stringMatching(/^mem_[0-9a-f]{12}$/), store: support, kind: "fact", version: 1, strength: 1, recallCount: 0,
      writer: { kind: "employee", id: "support-agent" }, sessionId: "session-1", todoId: null, indexed: false, pinned: false,
    });
    expect(h.namespace(support)).toMatch(/^hundredfold:[0-9a-f]{32}:board:support$/);
    expect(h.jobs()).toMatchObject([{ entry_id: entry.id, op: "put", ref: null, namespace: null }]);
    expect(h.activity(entry.id)).toMatchObject([{ action: "write", store: support, rule: "todo", actor: "support-agent", session_id: "session-1" }]);
  });

  it.each([
    ["nothing", "   ", "bad_request"],
    ["a null character", "a\0b", "bad_request"],
    ["more than 4,000 characters", "x".repeat(4001), "too_long"],
  ])("refuses %s and writes nothing", (_label, text, code) => {
    expect(failure(() => write(text)).code).toBe(code);
    expect([h.jobs(), h.activity()]).toEqual([[], []]);
  });

  it("counts characters, not UTF-16 units", () => {
    expect(write("\u{1F600}".repeat(4000)).text).toHaveLength(8000);
  });

  it("refuses a store it was not given, and a kind there is none of", () => {
    expect(failure(() => h.service.write({ stores, store: platform, text: "t", by: agent })).code).toBe("store_not_available");
    expect(failure(() => h.service.write({ stores, store: support, text: "t", kind: "note" as never, by: agent })).code).toBe("bad_request");
    expect(h.activity()).toEqual([]);
  });

  it("leaves nothing behind when any part of it fails", () => {
    h.db.exec("CREATE TRIGGER memory_test_fail BEFORE INSERT ON memory_activity BEGIN SELECT RAISE(ABORT, 'no'); END");
    try {
      expect(() => write()).toThrow();
      expect(h.jobs()).toEqual([]);
      expect(h.db.prepare("SELECT count(*) FROM memory_entries").pluck().get()).toBe(0);
    } finally {
      h.db.exec("DROP TRIGGER memory_test_fail");
    }
  });
});

describe("by id", () => {
  it("answers an entry in another store as it answers one that is not there", () => {
    const entry = write();
    const only = [platform];
    const elsewhere = failure(() => h.service.get({ stores: only, id: entry.id }));
    const nowhere = failure(() => h.service.get({ stores: only, id: "mem_000000000000" }));
    expect([elsewhere.code, elsewhere.message]).toEqual([nowhere.code, nowhere.message]);
    for (const change of [
      () => h.service.edit({ stores: only, id: entry.id, version: 1, text: "changed", by: agent }),
      () => h.service.archive({ stores: only, id: entry.id, version: 1, by: agent }),
      () => h.service.restore({ stores: only, id: entry.id, version: 1, by: person }),
      () => h.service.move({ stores: only, id: entry.id, version: 1, to: platform, by: person }),
    ]) {
      expect(failure(change).code).toBe("not_found");
    }
    expect(h.service.storeOf(entry.id)).toBe(support);
    expect(h.service.get({ stores, id: entry.id }).text).toBe("the deploy window is on Friday");
  });

  it("refuses a change to a version that has moved on, showing the entry as it is", () => {
    const entry = write();
    h.service.edit({ stores, id: entry.id, version: 1, text: "the window is Monday", by: person });
    const conflict = failure(() => h.service.edit({ stores, id: entry.id, version: 1, text: "the window is Tuesday", by: agent }));
    expect(conflict).toMatchObject({ code: "version_conflict", current: { text: "the window is Monday", version: 2 } });
    expect(failure(() => h.service.archive({ stores, id: entry.id, version: 1, by: agent })).code).toBe("version_conflict");
    expect(h.activity(entry.id).map((line) => line.action)).toEqual(["write", "edit"]);
  });
});

describe("editing", () => {
  it("keeps both texts in the history, makes the entry strong again and indexes it again", async () => {
    const entry = write();
    await h.index();
    h.clock.advance(30 * DAY);
    const edited = h.service.edit({ stores, id: entry.id, version: 1, text: "the window is Monday", by: person });
    expect(edited).toMatchObject({ version: 2, strength: 1, indexed: false, updatedAt: h.clock.now().toISOString() });
    expect(JSON.parse(h.activity(entry.id).at(-1)!.detail as string)).toEqual({ before: entry.text, after: "the window is Monday" });
    await h.index();
    expect([...h.backend.copies.values()].map((copy) => copy.text)).toEqual(["the window is Monday"]);
  });

  it("collapses several edits into the one put that has not run", () => {
    const entry = write();
    h.service.edit({ stores, id: entry.id, version: 1, text: "second", by: person });
    h.service.edit({ stores, id: entry.id, version: 2, text: "third", by: person });
    expect(h.jobs()).toMatchObject([{ op: "put", entry_id: entry.id }]);
  });

  it("indexes nothing for a change of kind alone, and refuses a change of nothing", async () => {
    const entry = write();
    await h.index();
    expect(h.service.edit({ stores, id: entry.id, version: 1, kind: "log", by: person })).toMatchObject({ kind: "log", indexed: true });
    expect(h.jobs()).toEqual([]);
    expect(failure(() => h.service.edit({ stores, id: entry.id, version: 2, by: person })).code).toBe("bad_request");
  });
});

describe("archive and restore", () => {
  it("take the copy out of the index and put it back, under the same id and history", async () => {
    const entry = write();
    await h.index();
    const archived = h.service.archive({ stores, id: entry.id, version: 1, by: agent });
    expect(archived).toMatchObject({ archivedReason: "session", version: 2, indexed: false });
    expect(h.db.prepare("SELECT index_ref, index_state FROM memory_entries").get()).toEqual({ index_ref: null, index_state: "none" });
    expect(h.jobs()).toMatchObject([{ op: "delete", ref: "ref-1", namespace: h.namespace(support) }]);

    // With the delete still waiting, the put queues behind it rather than replacing the copy about to go.
    const restored = h.service.restore({ stores, id: entry.id, version: 2, by: person });
    expect(restored).toMatchObject({ id: entry.id, store: support, archivedAt: null, version: 3, strength: 1 });
    expect(h.jobs().map((job) => job.op)).toEqual(["delete", "put"]);
    expect(h.activity(entry.id).map((line) => line.action)).toEqual(["write", "archive", "restore"]);
  });

  it("clear the reference only if the delete that carries it is queued", async () => {
    const entry = write();
    await h.index();
    h.db.exec("CREATE TRIGGER memory_test_fail BEFORE INSERT ON memory_index_jobs BEGIN SELECT RAISE(ABORT, 'no'); END");
    try {
      expect(() => h.service.archive({ stores, id: entry.id, version: 1, by: agent })).toThrow();
      expect(h.db.prepare("SELECT index_ref, archived_at, version FROM memory_entries").get()).toEqual({ index_ref: "ref-1", archived_at: null, version: 1 });
    } finally {
      h.db.exec("DROP TRIGGER memory_test_fail");
    }
  });

  it("changes nothing when the entry is already as asked", () => {
    const entry = write();
    expect(h.service.restore({ stores, id: entry.id, version: 1, by: person }).version).toBe(1);
    h.service.archive({ stores, id: entry.id, version: 1, by: person });
    expect(h.service.archive({ stores, id: entry.id, version: 2, by: person })).toMatchObject({ version: 2, archivedReason: "person" });
    expect(h.activity(entry.id)).toHaveLength(2);
  });

  it("takes the pin off a pinned entry, and records both", () => {
    const entry = write();
    h.db.prepare("UPDATE memory_entries SET pinned_at = 'then', pinned_by = 'person-1'").run();
    expect(h.service.archive({ stores, id: entry.id, version: 1, by: person, allowPinned: true }).pinned).toBe(false);
    expect(h.activity(entry.id).slice(1).map((line) => [line.action, line.actor])).toEqual([["unpin", "person-1"], ["archive", "person-1"]]);
  });
});

describe("moving", () => {
  const all = [...stores, platform];

  it("puts the entry in the new namespace and then removes the old copy, with a line for each side", async () => {
    const entry = write();
    await h.index();
    const moved = h.service.move({ stores: all, id: entry.id, version: 1, to: platform, by: person });
    expect(moved).toMatchObject({ id: entry.id, store: platform, movedFrom: support, version: 2, indexed: false });
    expect(h.db.prepare("SELECT index_ref FROM memory_entries").pluck().get()).toBeNull();
    expect(h.jobs()).toMatchObject([{ op: "put" }, { op: "delete", ref: "ref-1", namespace: h.namespace(support) }]);
    expect(h.activity(entry.id).slice(1)).toMatchObject([
      { action: "move", store: support, target: platform },
      { action: "move", store: platform, target: support },
    ]);
    await h.index();
    expect([...h.backend.copies.values()]).toMatchObject([{ namespace: h.namespace(platform) }]);
  });

  it("queues a put of its own, since one already waiting may be aimed at the old store", () => {
    const entry = write();
    h.service.move({ stores: all, id: entry.id, version: 1, to: platform, by: person });
    expect(h.jobs().map((job) => job.op)).toEqual(["put", "put"]);
  });

  it("keeps the store it was first written to, and names it only to who may use it", () => {
    const entry = write();
    h.service.move({ stores: all, id: entry.id, version: 1, to: platform, by: person });
    h.service.move({ stores: all, id: entry.id, version: 2, to: "company", by: person });
    expect(h.service.get({ stores: all, id: entry.id }).movedFrom).toBe(support);
    expect(h.service.get({ stores: ["company"], id: entry.id }).movedFrom).toBeNull();
  });

  it("moves an archived entry without indexing it, and restores it in its new store", () => {
    const entry = write();
    h.service.archive({ stores, id: entry.id, version: 1, by: person });
    h.db.exec("DELETE FROM memory_index_jobs");
    h.service.move({ stores: all, id: entry.id, version: 2, to: platform, by: person });
    expect(h.jobs()).toEqual([]);
    expect(h.service.restore({ stores: all, id: entry.id, version: 3, by: person }).store).toBe(platform);
  });

  it("needs the destination too, and does nothing for the store it is in", () => {
    const entry = write();
    expect(failure(() => h.service.move({ stores, id: entry.id, version: 1, to: platform, by: person })).code).toBe("store_not_available");
    expect(h.service.move({ stores, id: entry.id, version: 1, to: support, by: person }).version).toBe(1);
    expect(h.activity(entry.id)).toHaveLength(1);
  });
});

describe("a refused request", () => {
  it("is recorded under the store the caller names, with no text", () => {
    h.service.recordRefusal({
      store: platform, by: agent, rule: "private_mark", target: `board:${"x".repeat(500)}`,
      request: { kind: "write", route: "POST /api/memory/entries" }, entryId: "mem_1",
    });
    const [line] = h.activity();
    expect(line).toMatchObject({ action: "refused", store: platform, rule: "private_mark", entry_id: "mem_1", actor: "support-agent" });
    expect(line!.target).toHaveLength(128);
    expect(JSON.parse(line!.detail as string)).toEqual({ kind: "write", route: "POST /api/memory/entries" });
  });
});

describe("an archived department's store", () => {
  const archive = async (archived: boolean) => {
    const { setDepartmentArchived } = await import("../../work-items/department-archive.js");
    setDepartmentArchived(h.db, "support", archived, "TST");
  };

  it("takes no new entry and none moved in, while what it holds can still be changed and moved out", async () => {
    const all = [...stores, platform];
    const held = write("held before the department was archived");
    const outside = h.service.write({ stores: all, store: platform, text: "from elsewhere", by: person });
    await archive(true);
    try {
      expect(failure(() => write("new")).code).toBe("store_closed");
      expect(failure(() => h.service.move({ stores: all, id: outside.id, version: 1, to: support, by: person })).code).toBe("store_closed");
      expect(h.service.edit({ stores: all, id: held.id, version: 1, text: "corrected", by: person }).version).toBe(2);
      expect(h.service.archive({ stores: all, id: held.id, version: 2, by: person }).version).toBe(3);
      expect(h.service.restore({ stores: all, id: held.id, version: 3, by: person }).version).toBe(4);
      expect(h.service.move({ stores: all, id: held.id, version: 4, to: platform, by: person }).store).toBe(platform);
    } finally {
      await archive(false);
    }
  });
});

describe("a pinned entry", () => {
  const pinned = () => {
    const entry = write();
    h.db.prepare("UPDATE memory_entries SET pinned_at = 'then', pinned_by = 'person-1'").run();
    return entry;
  };

  it("is neither edited nor archived unless the caller says it may be, whatever version it read", () => {
    const entry = pinned();
    for (const version of [1, 9]) {
      expect(failure(() => h.service.edit({ stores, id: entry.id, version, text: "changed", by: agent })).code).toBe("pinned");
      expect(failure(() => h.service.archive({ stores, id: entry.id, version, by: agent })).code).toBe("pinned");
    }
    expect(h.service.get({ stores, id: entry.id })).toMatchObject({ version: 1, pinned: true, text: entry.text, archivedAt: null });
    expect(h.activity(entry.id)).toHaveLength(1);
  });

  it("keeps its pin through an edit that is allowed", () => {
    const entry = pinned();
    const edited = h.service.edit({ stores, id: entry.id, version: 1, text: "changed", by: person, allowPinned: true });
    expect(edited).toMatchObject({ version: 2, pinned: true, text: "changed" });
  });

  it("is still not found by a caller who may not use its store", () => {
    const entry = pinned();
    expect(failure(() => h.service.archive({ stores: [platform], id: entry.id, version: 1, by: agent })).code).toBe("not_found");
  });
});
