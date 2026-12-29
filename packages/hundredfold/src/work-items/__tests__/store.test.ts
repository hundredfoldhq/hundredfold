import { describe, it, expect, beforeAll } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { costOfUsage } from "../../shared/model-pricing.js";

// Point the registry DB at a throwaway dir BEFORE importing it (SESSIONS_DB is
// resolved from HUNDREDFOLD_HOME at module load). This keeps the suite off the live DB.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-wi-"));
process.env.HUNDREDFOLD_HOME = tmp;

type Store = typeof import("../store.js");
type Reg = typeof import("../../sessions/registry.js");
let store: Store;
let reg: Reg;
let db: import("better-sqlite3").Database;

function insertSession(id: string, engine = "claude"): void {
  db.prepare(
    `INSERT INTO sessions (id, engine, source, source_ref, status, created_at, last_activity)
     VALUES (?, ?, 'cron', ?, 'idle', ?, ?)`,
  ).run(id, engine, `cron:${id}`, "2026-07-01T00:00:00.000Z", "2026-07-01T00:00:00.000Z");
}

beforeAll(async () => {
  store = await import("../store.js");
  reg = await import("../../sessions/registry.js");
  db = (await import("../../shared/db.js")).initDb();
});

describe("work-item store — schema", () => {
  it("creates the work_items table and the sessions.work_item_id column in initDb", () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='work_items'")
      .all();
    expect(tables.length).toBe(1);
    const cols = db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
    expect(new Set(cols.map((c) => c.name)).has("work_item_id")).toBe(true);
  });
});

describe("work-item store — create / get / list", () => {
  it("creates an item with sane defaults and reads it back", () => {
    const wi = store.createWorkItem({ title: "Design the dispatcher" });
    expect(wi.id).toMatch(/^JIN-[1-9][0-9]*$/);
    expect(wi.status).toBe("backlog");
    expect(wi.priority).toBe(2);
    expect(wi.source).toBe("human");
    expect(wi.version).toBe(1);
    expect(wi.closedAt).toBeNull();

    const fetched = store.getWorkItem(wi.id);
    expect(fetched).toMatchObject({ id: wi.id, title: "Design the dispatcher", status: "backlog", version: 1 });
  });

  it("filters listWorkItems by status / department / assignee", () => {
    store.createWorkItem({ title: "blocked one", status: "blocked", department: "alpha", assignee: "ana" });
    store.createWorkItem({ title: "other dept", status: "blocked", department: "beta", assignee: "bo" });

    const blocked = store.listWorkItems({ status: "blocked" });
    expect(blocked.length).toBeGreaterThanOrEqual(2);
    expect(blocked.every((w) => w.status === "blocked")).toBe(true);

    const alpha = store.listWorkItems({ department: "alpha" });
    expect(alpha.every((w) => w.department === "alpha")).toBe(true);
    expect(alpha.some((w) => w.title === "blocked one")).toBe(true);

    const ana = store.listWorkItems({ assignee: "ana" });
    expect(ana.every((w) => w.assignee === "ana")).toBe(true);
  });

  it("getWorkItem returns undefined for an unknown id", () => {
    expect(store.getWorkItem("JIN-999")).toBeUndefined();
  });
});

describe("work-item store — kept order", () => {
  it("order=kept puts kept Todos first, each group by rank, and pages in that order; the default order is unchanged", async () => {
    const kept = await import("../kept.js");
    const dept = "kept-order-fixture";
    const low = store.createWorkItem({ title: "unkept, lowest rank", status: "backlog", department: dept });
    const mid = store.createWorkItem({ title: "unkept, middle rank", status: "backlog", department: dept });
    const pinHigh = store.createWorkItem({ title: "kept, high rank number", status: "backlog", department: dept });
    const pinLow = store.createWorkItem({ title: "kept, low rank number", status: "backlog", department: dept });
    store.updateWorkItem(low.id, { rank: 1 }, "operator");
    store.updateWorkItem(mid.id, { rank: 2 }, "operator");
    store.updateWorkItem(pinHigh.id, { rank: 9000 }, "operator");
    store.updateWorkItem(pinLow.id, { rank: 5 }, "operator");
    kept.setWorkItemKept(db, pinHigh.id, true);
    kept.setWorkItemKept(db, pinLow.id, true);

    const ids = (filter: Parameters<Store["queryWorkItems"]>[0]) => store.queryWorkItems(filter).workItems.map((item) => item.id);
    expect(ids({ status: "backlog", department: dept, order: "kept" })).toEqual([pinLow.id, pinHigh.id, low.id, mid.id]);
    // A page boundary falls inside the order, not before it.
    expect(ids({ status: "backlog", department: dept, order: "kept", limit: 2 })).toEqual([pinLow.id, pinHigh.id]);
    expect(ids({ status: "backlog", department: dept, order: "kept", limit: 2, offset: 2 })).toEqual([low.id, mid.id]);
    // Without the opt-in, rank alone orders the column.
    expect(ids({ status: "backlog", department: dept })).toEqual([low.id, mid.id, pinLow.id, pinHigh.id]);

    // Unpinning returns a Todo to its rank among the unpinned.
    kept.setWorkItemKept(db, pinLow.id, false);
    expect(ids({ status: "backlog", department: dept, order: "kept" })).toEqual([pinHigh.id, low.id, mid.id, pinLow.id]);
  });
});

describe("work-item store — manual rank", () => {
  it("persists rank and orders ranked rows first within a filtered group", () => {
    const first = store.createWorkItem({ title: "rank first", status: "backlog", department: "rank-fixture" });
    const second = store.createWorkItem({ title: "rank second", status: "backlog", department: "rank-fixture" });
    const unranked = store.createWorkItem({ title: "rank unset", status: "backlog", department: "rank-fixture" });
    db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run("2032-01-01T00:00:00.000Z", unranked.id);

    expect(store.updateWorkItem(first.id, { rank: 10 }, "operator")?.rank).toBe(10);
    expect(store.updateWorkItem(second.id, { rank: 20 }, "operator")?.rank).toBe(20);

    const ordered = store.listWorkItems({ status: "backlog", department: "rank-fixture" });
    expect(ordered.map((item) => item.id)).toEqual([first.id, second.id, unranked.id]);
  });

  it("clearing rank returns a row to deterministic newest-first fallback ordering", () => {
    const older = store.createWorkItem({ title: "older unranked", status: "backlog", department: "rank-clear-fixture" });
    const newer = store.createWorkItem({ title: "newer unranked", status: "backlog", department: "rank-clear-fixture" });
    db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run("2030-01-01T00:00:00.000Z", older.id);
    db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run("2031-01-01T00:00:00.000Z", newer.id);

    store.updateWorkItem(older.id, { rank: 5 }, "operator");
    expect(store.listWorkItems({ status: "backlog", department: "rank-clear-fixture" })[0]?.id).toBe(older.id);

    store.updateWorkItem(older.id, { rank: null }, "operator");
    db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run("2030-01-01T00:00:00.000Z", older.id);
    const fallback = store.listWorkItems({ status: "backlog", department: "rank-clear-fixture" });
    expect(fallback.map((item) => item.id)).toEqual([newer.id, older.id]);
    expect(store.getWorkItem(older.id)?.rank).toBeNull();
  });
});

describe("work-item store — closed order", () => {
  function closeAt(id: string, status: "done" | "cancelled", at: string): void {
    db.prepare("INSERT INTO work_item_events (id, work_item_id, kind, from_status, to_status, actor, detail, created_at) VALUES (?, ?, 'status_change', 'executing', ?, 'operator', NULL, ?)")
      .run(`wie_${id}_${status}_${at}`, id, status, at);
  }

  for (const status of ["done", "cancelled"] as const) {
    it(`lists ${status} Todos newest-closed first, ignoring rank and later activity`, () => {
      const department = `closed-order-${status}`;
      const make = (title: string) => store.createWorkItem({ title, status, department });
      const oldest = make("closed first");
      const middle = make("closed second");
      const newest = make("closed last");
      const unlogged = make("no status event");
      closeAt(oldest.id, status, "2031-01-01T00:00:00.000Z");
      closeAt(middle.id, status, "2031-02-01T00:00:00.000Z");
      closeAt(newest.id, status, "2031-03-01T00:00:00.000Z");
      // Rank left over from open days, and a comment long after closing, must not move a card.
      store.updateWorkItem(oldest.id, { rank: 1 }, "operator");
      db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run("2035-01-01T00:00:00.000Z", oldest.id);
      db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run("2031-02-15T00:00:00.000Z", unlogged.id);
      // A row from before the log existed has no event to date it: updated_at stands in.
      db.prepare("DELETE FROM work_item_events WHERE work_item_id = ?").run(unlogged.id);

      const closed = store.queryWorkItems({ status, department, order: "closed" }).workItems.map((i) => i.id);
      expect(closed).toEqual([newest.id, unlogged.id, middle.id, oldest.id]);

      // Pages walk the same order.
      const page = store.queryWorkItems({ status, department, order: "closed", limit: 2, offset: 2 });
      expect(page.workItems.map((i) => i.id)).toEqual([middle.id, oldest.id]);

      // Without the opt-in the default (rank, then updated_at) order is unchanged.
      expect(store.queryWorkItems({ status, department }).workItems[0]?.id).toBe(oldest.id);
    });
  }

  it("ignores events that carry a status without moving the Todo into it", () => {
    const department = "closed-order-note";
    const settled = store.createWorkItem({ title: "settled", status: "done", department });
    const other = store.createWorkItem({ title: "other", status: "done", department });
    closeAt(settled.id, "done", "2031-01-01T00:00:00.000Z");
    closeAt(other.id, "done", "2031-02-01T00:00:00.000Z");
    db.prepare("INSERT INTO work_item_events (id, work_item_id, kind, from_status, to_status, actor, detail, created_at) VALUES (?, ?, 'note', NULL, 'done', 'operator', NULL, ?)")
      .run("wie_stray_note", settled.id, "2035-01-01T00:00:00.000Z");
    expect(store.queryWorkItems({ status: "done", department, order: "closed" }).workItems.map((i) => i.id))
      .toEqual([other.id, settled.id]);
  });

  it("uses the latest entry into the current status after a reopen", () => {
    const department = "closed-order-reopen";
    const reopened = store.createWorkItem({ title: "reopened", status: "done", department });
    const steady = store.createWorkItem({ title: "steady", status: "done", department });
    closeAt(reopened.id, "done", "2031-01-01T00:00:00.000Z");
    closeAt(steady.id, "done", "2031-02-01T00:00:00.000Z");
    closeAt(reopened.id, "done", "2031-03-01T00:00:00.000Z");
    expect(store.queryWorkItems({ status: "done", department, order: "closed" }).workItems.map((i) => i.id))
      .toEqual([reopened.id, steady.id]);
  });
});

describe("work-item store — idempotent source_ref", () => {
  it("returns the existing row for a repeated (source, source_ref)", () => {
    const ref = "cron:job-x:1751328000000";
    const first = store.createWorkItem({ title: "fire 1", source: "cron", sourceRef: ref });
    const second = store.createWorkItem({ title: "fire 1 retry", source: "cron", sourceRef: ref });
    expect(second.id).toBe(first.id);
    // No duplicate row, and the title is the original (existing row returned as-is).
    const rows = db.prepare("SELECT * FROM work_items WHERE source = 'cron' AND source_ref = ?").all(ref);
    expect(rows.length).toBe(1);
    expect(second.title).toBe("fire 1");
  });

  it("allows many NULL source_ref items to coexist (partial unique index)", () => {
    const a = store.createWorkItem({ title: "manual a" });
    const b = store.createWorkItem({ title: "manual b" });
    expect(a.id).not.toBe(b.id);
  });
});

describe("work-item store — CHECK constraints", () => {
  it("rejects an invalid status", () => {
    expect(() =>
      store.createWorkItem({ title: "bad", status: "open" as unknown as "backlog" }),
    ).toThrow();
  });

  it("rejects an out-of-range priority", () => {
    expect(() => store.createWorkItem({ title: "bad pri", priority: 9 })).toThrow();
  });

  it("rejects an invalid source", () => {
    expect(() =>
      store.createWorkItem({ title: "bad src", source: "manual" as unknown as "human" }),
    ).toThrow();
  });
});

describe("work-item store — linkSession + read-back (GRS-002 consumer path)", () => {
  it("links a session and lists it back via listSessionsByWorkItem", () => {
    insertSession("sess-link-1");
    const wi = store.createWorkItem({ title: "linked work", source: "cron", sourceRef: "cron:linkjob:1" });
    store.linkSession(wi.id, "sess-link-1");

    const sessions = reg.listSessionsByWorkItem(wi.id);
    expect(sessions.map((s) => s.id)).toContain("sess-link-1");

    const row = db.prepare("SELECT work_item_id FROM sessions WHERE id = 'sess-link-1'").get() as {
      work_item_id: string;
    };
    expect(row.work_item_id).toBe(wi.id);
  });

  it("is atomic: linking to a missing work item rolls back the session write", () => {
    insertSession("sess-link-2");
    expect(() => store.linkSession("JIN-999", "sess-link-2")).toThrow(/work item/);
    // The session update inside the same transaction must have rolled back.
    const row = db.prepare("SELECT work_item_id FROM sessions WHERE id = 'sess-link-2'").get() as {
      work_item_id: string | null;
    };
    expect(row.work_item_id).toBeNull();
  });

  it("throws when the session does not exist", () => {
    const wi = store.createWorkItem({ title: "no session" });
    expect(() => store.linkSession(wi.id, "sess-nope")).toThrow(/session/);
  });

  it("is idempotent-in-writes: re-linking the same pair does not bump updated_at (GRS-003b-2b)", () => {
    insertSession("sess-link-idem");
    const wi = store.createWorkItem({ title: "idem link", source: "cron", sourceRef: "cron:idemjob:1" });
    store.linkSession(wi.id, "sess-link-idem");

    // Stamp a sentinel updated_at that a real write could never reproduce, so the assertion
    // is deterministic (not vulnerable to a same-millisecond timestamp collision).
    const sentinel = "2020-01-01T00:00:00.000Z";
    db.prepare("UPDATE work_items SET updated_at = ? WHERE id = ?").run(sentinel, wi.id);

    // A redundant re-link (e.g. the guard-time bridge repair on a re-fire) must be a no-op write.
    store.linkSession(wi.id, "sess-link-idem");

    expect(store.getWorkItem(wi.id)!.updatedAt).toBe(sentinel);
    // The link itself is still intact.
    expect(reg.listSessionsByWorkItem(wi.id).map((s) => s.id)).toContain("sess-link-idem");
  });
});

describe("work-item store — raw status write door", () => {
  it("does not export updateStatus; lifecycle writes go through transitions", () => {
    expect("updateStatus" in store).toBe(false);
  });
});

describe("work-item store — GRS-021a Todo model fields", () => {
  it("round-trips budgetUsd and starts rounds at zero", () => {
    const wi = store.createWorkItem({ title: "elevated", budgetUsd: 12.5 });
    const fetched = store.getWorkItem(wi.id)!;
    expect(fetched.budgetUsd).toBe(12.5);
    expect(fetched.rounds).toBe(0);
  });

  it("leaves the retired acceptance and verify_policy columns alone: old data stays, nothing surfaces it", () => {
    const wi = store.createWorkItem({ title: "legacy row" });
    db.prepare("UPDATE work_items SET acceptance = ?, verify_policy = ? WHERE id = ?").run("- [ ] old criteria", '{"mode":"thorough"}', wi.id);
    const fetched = store.getWorkItem(wi.id)! as unknown as Record<string, unknown>;
    expect(fetched).not.toHaveProperty("acceptance");
    expect(fetched).not.toHaveProperty("verifyPolicy");
    const raw = db.prepare("SELECT acceptance, verify_policy FROM work_items WHERE id = ?").get(wi.id);
    expect(raw).toEqual({ acceptance: "- [ ] old criteria", verify_policy: '{"mode":"thorough"}' });
  });

  it("autoClosesOnSuccess: only cron provenance closes without review (legacy workflow provenance is reviewed)", () => {
    expect(store.autoClosesOnSuccess({ source: "cron" })).toBe(true);
    for (const source of ["workflow", "delegation", "human", "session", "connector", "goal"] as const) {
      expect(store.autoClosesOnSuccess({ source })).toBe(false);
    }
  });

  it("getWorkItemBySourceRef resolves machine-minted items by their stable key", () => {
    const wi = store.createWorkItem({ title: "run item", source: "workflow", sourceRef: "workflow:wf-1:run-9" });
    expect(store.getWorkItemBySourceRef("workflow", "workflow:wf-1:run-9")?.id).toBe(wi.id);
    expect(store.getWorkItemBySourceRef("workflow", "workflow:wf-1:run-none")).toBeUndefined();
  });

  it("listWorkItems filters by source", () => {
    store.createWorkItem({ title: "wf item", source: "workflow", sourceRef: "workflow:wf-2:run-1" });
    const byedSource = store.listWorkItems({ source: "workflow" });
    expect(byedSource.length).toBeGreaterThanOrEqual(1);
    expect(byedSource.every((w) => w.source === "workflow")).toBe(true);
  });

  it("getWorkItemSpend derives live spend from linked sessions' total_cost (never stored)", () => {
    const wi = store.createWorkItem({ title: "costed" });
    expect(store.getWorkItemSpend(wi.id)).toBe(0);
    for (const [id, cost] of [["sess-cost-1", 1.25], ["sess-cost-2", 0.5]] as const) {
      insertSession(id);
      db.prepare("UPDATE sessions SET total_cost = ? WHERE id = ?").run(cost, id);
      store.linkSession(wi.id, id);
    }
    expect(store.getWorkItemSpend(wi.id)).toBeCloseTo(1.75);
  });

  it("rolls two incremental Codex turn costs into a Codex-only Todo", () => {
    const wi = store.createWorkItem({ title: "Codex costed" });
    insertSession("sess-codex-cost", "codex");
    store.linkSession(wi.id, "sess-codex-cost");

    const first = costOfUsage("gpt-5.5", {
      inputTokens: 3_000,
      cachedInputTokens: 1_000,
      outputTokens: 500,
    })!;
    const second = costOfUsage("gpt-5.5", {
      inputTokens: 2_000,
      cachedInputTokens: 1_000,
      outputTokens: 400,
    })!;
    reg.recordTurnAccounting("sess-codex-cost", { cost: first, numTurns: 1 });
    reg.recordTurnAccounting("sess-codex-cost", { cost: second, numTurns: 1 });

    const expected = costOfUsage("gpt-5.5", {
      inputTokens: 5_000,
      cachedInputTokens: 2_000,
      outputTokens: 900,
    })!;
    expect(db.prepare("SELECT total_cost FROM sessions WHERE id = ?").pluck().get("sess-codex-cost")).toBe(expected);
    expect(store.getWorkItemSpend(wi.id)).toBe(expected);
  });
});

describe("work-item store — events (append-only audit)", () => {
  it("createWorkItem appends a 'created' event exactly once (idempotent repeat appends none)", () => {
    const ref = "cron:evt-job:1";
    const wi = store.createWorkItem({ title: "evented", source: "cron", sourceRef: ref });
    store.createWorkItem({ title: "evented retry", source: "cron", sourceRef: ref });
    const events = store.listWorkItemEvents(wi.id);
    expect(events.filter((e) => e.kind === "created")).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "created", toStatus: "backlog", actor: "cron", detail: { sourceRef: ref } });
  });

  it("linkSession appends 'session_linked' on a real write and none on the idempotent re-link", () => {
    insertSession("sess-evt-link");
    const wi = store.createWorkItem({ title: "link evented" });
    store.linkSession(wi.id, "sess-evt-link");
    store.linkSession(wi.id, "sess-evt-link"); // idempotent — no second event
    const linkEvents = store.listWorkItemEvents(wi.id).filter((e) => e.kind === "session_linked");
    expect(linkEvents).toHaveLength(1);
    expect(linkEvents[0].detail).toEqual({ sessionId: "sess-evt-link", role: "execute" });
  });

  it("linkSession stamps the session's agent on 'session_linked'", () => {
    insertSession("sess-evt-employee");
    db.prepare("UPDATE sessions SET employee = 'link-dev' WHERE id = ?").run("sess-evt-employee");
    const wi = store.createWorkItem({ title: "link with agent" });
    store.linkSession(wi.id, "sess-evt-employee", null, "execute", { via: "delegation" });
    const linkEvents = store.listWorkItemEvents(wi.id).filter((e) => e.kind === "session_linked");
    expect(linkEvents[0].detail).toEqual({ sessionId: "sess-evt-employee", role: "execute", employee: "link-dev", via: "delegation" });
  });

  it("listWorkItemEvents returns oldest-first and tolerates corrupt detail JSON", () => {
    const wi = store.createWorkItem({ title: "ordered events" });
    store.appendWorkItemEvent({ workItemId: wi.id, kind: "note", detail: { n: 1 } });
    store.appendWorkItemEvent({ workItemId: wi.id, kind: "note", detail: { n: 2 } });
    db.prepare("UPDATE work_item_events SET detail = 'broken{' WHERE work_item_id = ? AND detail LIKE '%\"n\":1%'").run(wi.id);
    const events = store.listWorkItemEvents(wi.id);
    expect(events.map((e) => e.kind)).toEqual(["created", "note", "note"]);
    expect(events[1].detail).toBeNull(); // corrupt → null, never a crash
    expect(events[2].detail).toEqual({ n: 2 });
  });
});
