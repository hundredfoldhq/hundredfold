import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyEdit, copyOf, dataOf, type Copy } from "../shared-copy.js";
import type { Declaration, SharedStore } from "../shared-store.js";
import type { SharedChange, SharedItem, SharedSnapshot } from "../shared-types.js";

// HUNDREDFOLD_HOME before anything reaches paths.js, which reads it once.
process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-shared-"));

let Store: typeof import("../shared-store.js").SharedStore;
let initDb: typeof import("../../shared/db.js").initDb;
let deleteAppData: typeof import("../data.js").deleteAppData;

beforeAll(async () => {
  ({ SharedStore: Store } = await import("../shared-store.js"));
  ({ initDb } = await import("../../shared/db.js"));
  ({ deleteAppData } = await import("../data.js"));
});

const KEYS: Declaration[] = [
  { key: "steps", kind: "list" },
  { key: "freezer", kind: "map" },
  { key: "session", kind: "value", initial: { startedAt: null } },
];

let apps = 0;
/** A store with the three keys declared, for an app no other test uses. */
function made(): { store: SharedStore; app: string; changes: SharedChange[] } {
  const store = new Store();
  const app = `app-${++apps}`;
  expect(store.declare(app, KEYS)).toBeNull();
  const changes: SharedChange[] = [];
  store.subscribe(app, { change: (_change, json) => void changes.push(JSON.parse(json()) as SharedChange), reset: () => {} });
  return { store, app, changes };
}

const items = (store: SharedStore, app: string) => store.read(app, "steps")!.value as SharedItem[];
const titles = (store: SharedStore, app: string) => items(store, app).map((item) => item.title);
const push = (store: SharedStore, app: string, title: string) => store.apply(app, "steps", { op: "push", item: { title } }).item!;

/** What a restarted gateway reads. */
function reread(app: string): SharedSnapshot {
  const store = new Store();
  store.declare(app, KEYS);
  return store.snapshot(app);
}

function refusal(work: () => unknown): { code: string; message: string } {
  try {
    work();
  } catch (err) {
    return { code: (err as { code: string }).code, message: (err as Error).message };
  }
  throw new Error("expected a refusal");
}

describe("every operation", () => {
  it("sets a value, which reads as its initial until then", () => {
    const { store, app, changes } = made();
    expect(store.read(app, "session")).toEqual({ key: "session", kind: "value", value: { startedAt: null }, version: 0 });
    expect(store.apply(app, "session", { op: "set", value: { startedAt: 5 } })).toEqual({ version: 1 });
    expect(store.read(app, "session")).toMatchObject({ value: { startedAt: 5 }, version: 1 });
    expect(store.apply(app, "session", { op: "set", value: null })).toEqual({ version: 2 });
    expect(store.read(app, "session")!.value).toBeNull();
    expect(changes).toEqual([
      { key: "session", op: "set", value: { startedAt: 5 }, version: 1 },
      { key: "session", op: "set", value: null, version: 2 },
    ]);
    expect(reread(app).data.session).toEqual({ kind: "value", value: null });
  });

  it("pushes with an 8-character id and a time, and takes neither from the caller", () => {
    const { store, app, changes } = made();
    const reply = store.apply(app, "steps", { op: "push", item: { title: "Rice", id: "mine", updatedAt: 1 } });
    expect(reply.item).toEqual({ title: "Rice", id: expect.stringMatching(/^[a-z0-9]{8}$/), updatedAt: expect.any(Number) });
    expect(reply.item!.updatedAt).toBeGreaterThan(1);
    expect(changes).toEqual([{ key: "steps", op: "push", item: reply.item, index: 0, version: 1 }]);
    expect(reread(app).data.steps!.value).toEqual([reply.item]);
  });

  it("updates only the fields given, so two writers to different fields of one item both win", () => {
    const { store, app, changes } = made();
    const step = store.apply(app, "steps", { op: "push", item: { title: "Rice", minutes: 20, status: "waiting" } }).item!;
    store.apply(app, "steps", { op: "update", id: step.id, patch: { status: "running" } });
    const last = store.apply(app, "steps", { op: "update", id: step.id, patch: { minutes: 25, id: "other" } });
    expect(last.item).toMatchObject({ id: step.id, title: "Rice", minutes: 25, status: "running" });
    expect(changes[2]).toEqual({ key: "steps", op: "update", id: step.id, patch: { minutes: 25 }, updatedAt: last.item!.updatedAt, version: 3 });
    expect(reread(app).data.steps!.value).toEqual([last.item]);
    // The same field goes to the later write.
    store.apply(app, "steps", { op: "update", id: step.id, patch: { minutes: 30 } });
    expect(items(store, app)[0]).toMatchObject({ minutes: 30 });
  });

  it("removes, moves and clears a list", () => {
    const { store, app, changes } = made();
    const [a, b, c] = ["a", "b", "c"].map((title) => push(store, app, title));
    store.apply(app, "steps", { op: "move", id: c!.id, toIndex: 0 });
    store.apply(app, "steps", { op: "move", id: a!.id, toIndex: 99 });
    expect(titles(store, app)).toEqual(["c", "b", "a"]);
    expect(changes.slice(3)).toEqual([
      { key: "steps", op: "move", id: c!.id, toIndex: 0, version: 4 },
      { key: "steps", op: "move", id: a!.id, toIndex: 2, version: 5 },
    ]);
    store.apply(app, "steps", { op: "remove", id: b!.id });
    expect(titles(store, app)).toEqual(["c", "a"]);
    expect((reread(app).data.steps!.value as SharedItem[]).map((item) => item.title)).toEqual(["c", "a"]);
    store.apply(app, "steps", { op: "clear" });
    expect(items(store, app)).toEqual([]);
    expect(reread(app).data.steps).toEqual({ kind: "list", value: [] });
  });

  it("keeps the order when a move finds no gap, renumbering the list", () => {
    const { store, app } = made();
    const ids = ["a", "b", "c", "d"].map((title) => push(store, app, title).id);
    // Each move halves the gap before the second item; 1024 runs out after ten.
    for (let i = 0; i < 40; i++) store.apply(app, "steps", { op: "move", id: ids[2 + (i % 2)], toIndex: 1 });
    expect(titles(store, app)).toEqual(["a", "d", "c", "b"]);
    const rows = initDb().prepare("SELECT item_id, pos FROM app_shared_items WHERE app_id = ? ORDER BY pos").all(app) as Array<{ item_id: string; pos: number }>;
    expect(new Set(rows.map((row) => row.pos)).size).toBe(4);
    expect(rows.map((row) => row.item_id)).toEqual(items(store, app).map((item) => item.id));
    expect((reread(app).data.steps!.value as SharedItem[]).map((item) => item.title)).toEqual(["a", "d", "c", "b"]);
  });

  it("sets and deletes map entries, keeping any key a plain key", () => {
    const { store, app, changes } = made();
    store.apply(app, "freezer", { op: "mapSet", mapKey: "curry", value: { portions: 2 } });
    store.apply(app, "freezer", { op: "mapSet", mapKey: "__proto__", value: 1 });
    store.apply(app, "freezer", { op: "mapSet", mapKey: "curry", value: { portions: 4 } });
    expect(Object.entries(store.read(app, "freezer")!.value as object)).toEqual([["curry", { portions: 4 }], ["__proto__", 1]]);
    expect(Object.entries(reread(app).data.freezer!.value as object)).toEqual([["curry", { portions: 4 }], ["__proto__", 1]]);
    store.apply(app, "freezer", { op: "mapDelete", mapKey: "__proto__" });
    expect(changes[3]).toEqual({ key: "freezer", op: "mapDelete", mapKey: "__proto__", version: 4 });
    expect(store.read(app, "freezer")!.value).toEqual({ curry: { portions: 4 } });
  });

  it("changes nothing, and bumps no version, for a write with nothing to do", () => {
    const { store, app, changes } = made();
    const step = push(store, app, "a");
    for (const [key, op] of [
      ["steps", { op: "remove", id: "nosuchid" }],
      ["steps", { op: "move", id: step.id, toIndex: 0 }],
      ["freezer", { op: "mapDelete", mapKey: "none" }],
    ] as const) expect(store.apply(app, key, op)).toEqual({ version: 1 });
    store.apply(app, "steps", { op: "clear" });
    expect(store.apply(app, "steps", { op: "clear" })).toEqual({ version: 2 });
    expect(changes).toHaveLength(2);
  });

  it("keeps a copy that applies its changes equal to what it holds", () => {
    const { store, app } = made();
    const copies = new Map<string, Copy>(Object.entries(store.snapshot(app).data).map(([key, data]) => [key, copyOf(data)]));
    store.subscribe(app, { change: (change) => applyEdit(copies.get(change.key)!, JSON.parse(JSON.stringify(change)) as SharedChange), reset: () => {} });
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    for (let i = 0; i < 400; i++) {
      const list = items(store, app);
      const id = list.length > 0 ? list[random(list.length)]!.id : "nosuchid";
      const ops = [
        ["steps", { op: "push", item: { n: i } }],
        ["steps", { op: "push", item: { n: i } }],
        ["steps", list.length > 0 ? { op: "update", id, patch: { [`f${random(3)}`]: i } } : { op: "clear" }],
        ["steps", list.length > 0 ? { op: "move", id, toIndex: random(list.length) } : { op: "clear" }],
        ["steps", { op: "remove", id }],
        ["freezer", { op: "mapSet", mapKey: `k${random(5)}`, value: i }],
        ["freezer", { op: "mapDelete", mapKey: `k${random(5)}` }],
        ["session", { op: "set", value: { i } }],
      ] as const;
      const [key, op] = ops[random(ops.length)]!;
      store.apply(app, key, op);
    }
    const held = store.snapshot(app);
    expect(held.data).toEqual(Object.fromEntries([...copies].map(([key, copy]) => [key, dataOf(copy)])));
    expect(reread(app)).toEqual(held);
  });
});

describe("caps", () => {
  const big = (bytes: number) => "x".repeat(bytes);

  it("refuses one value, list item or map entry past 256 KB, naming the cap", () => {
    const { store, app, changes } = made();
    const step = push(store, app, "a");
    for (const [key, op] of [
      ["session", { op: "set", value: big(256 * 1024) }],
      ["steps", { op: "push", item: { text: big(256 * 1024) } }],
      ["steps", { op: "update", id: step.id, patch: { text: big(256 * 1024) } }],
      ["freezer", { op: "mapSet", mapKey: "k", value: big(256 * 1024) }],
      ["freezer", { op: "mapSet", mapKey: big(256 * 1024), value: 1 }],
    ] as const) expect(refusal(() => store.apply(app, key, op))).toEqual({ code: "too-large", message: expect.stringContaining("capped at 256 KB") });
    expect(changes).toHaveLength(1);
    expect(titles(store, app)).toEqual(["a"]);
    store.apply(app, "session", { op: "set", value: big(256 * 1024 - 2) });
  });

  it("refuses a write past 5 MB for the app, naming the cap, and lets a shrinking one through", () => {
    const { store, app } = made();
    for (let i = 0; i < 25; i++) store.apply(app, "freezer", { op: "mapSet", mapKey: `k${i}`, value: big(200 * 1024) });
    expect(refusal(() => store.apply(app, "freezer", { op: "mapSet", mapKey: "more", value: big(200 * 1024) }))).toEqual({ code: "too-large", message: expect.stringContaining("capped at 5 MB per app") });
    store.apply(app, "freezer", { op: "mapDelete", mapKey: "k0" });
    store.apply(app, "freezer", { op: "mapSet", mapKey: "k1", value: big(10) });
    store.apply(app, "freezer", { op: "mapSet", mapKey: "more", value: big(200 * 1024) });
    const stored = initDb().prepare("SELECT bytes FROM app_shared_version WHERE app_id = ?").pluck().get(app) as number;
    const rows = initDb().prepare("SELECT SUM(LENGTH(CAST(item_id AS BLOB)) + LENGTH(CAST(value AS BLOB))) FROM app_shared_items WHERE app_id = ?").pluck().get(app) as number;
    expect(stored).toBe(rows);
  });
});

describe("what is refused", () => {
  it("is a key the app does not declare, the wrong kind and an op that is not one", () => {
    const { store, app } = made();
    const step = push(store, app, "a");
    const code = (key: string, op: unknown) => refusal(() => store.apply(app, key, op)).code;
    expect(code("other", { op: "set", value: 1 })).toBe("not-declared");
    expect(code("session", { op: "push", item: {} })).toBe("kind");
    expect(code("steps", { op: "set", value: 1 })).toBe("kind");
    expect(code("steps", { op: "update", id: "nosuchid", patch: {} })).toBe("no-item");
    expect(code("steps", { op: "move", id: "nosuchid", toIndex: 0 })).toBe("no-item");
    for (const op of [null, 1, {}, { op: "toString" }]) expect(code("steps", op)).toBe("invalid");
    for (const item of [null, "text", [1]]) expect(code("steps", { op: "push", item })).toBe("invalid");
    expect(code("steps", { op: "update", id: step.id, patch: [1] })).toBe("invalid");
    expect(code("steps", { op: "move", id: step.id, toIndex: 0.5 })).toBe("invalid");
    expect(code("session", { op: "set" })).toBe("invalid");
    expect(code("session", { op: "set", value: 1n })).toBe("invalid");
    expect(code("freezer", { op: "mapSet", mapKey: 1, value: 1 })).toBe("invalid");
    expect(store.snapshot(app).version).toBe(1);
  });

  it("is a key declared as another kind than it is stored as", () => {
    const { store, app } = made();
    expect(store.declare(app, [{ key: "steps", kind: "map" }])).toContain('shared data "steps" is stored as a list, and this code declares it as a map');
    // What was declared still holds.
    push(store, app, "a");
    expect(new Store().declare(app, [{ key: "steps", kind: "value", initial: 1 }])).toContain("stored as a list");
  });

  it("is not another app's: two apps with one key see only their own", () => {
    const first = made();
    const second = made();
    push(first.store, first.app, "a");
    expect(items(second.store, second.app)).toEqual([]);
    expect(items(first.store, second.app)).toEqual([]);
    expect(second.changes).toEqual([]);
  });
});

describe("an app's data let go", () => {
  it("keeps the rows of a key no longer declared, listed but taking no writes", () => {
    const { store, app } = made();
    push(store, app, "a");
    expect(store.declare(app, [{ key: "freezer", kind: "map" }])).toBeNull();
    expect(Object.keys(store.snapshot(app).data)).toContain("steps");
    expect(Object.keys(store.snapshot(app, { declaredOnly: true }).data)).toEqual(["freezer"]);
    expect(store.read(app, "steps")).not.toBeNull();
    expect(refusal(() => push(store, app, "b")).code).toBe("not-declared");
  });

  it("is deleted with the app's data, and whoever listens is told", async () => {
    const { store, app } = made();
    push(store, app, "a");
    store.apply(app, "session", { op: "set", value: 1 });
    let resets = 0;
    store.subscribe(app, { change: () => {}, reset: () => resets++ });
    await deleteAppData(app, fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-shared-data-")));
    store.drop(app);
    expect(resets).toBe(1);
    for (const table of ["app_shared", "app_shared_items", "app_shared_version"]) expect(initDb().prepare(`SELECT COUNT(*) FROM ${table} WHERE app_id = ?`).pluck().get(app)).toBe(0);
    store.declare(app, KEYS);
    expect(store.snapshot(app)).toEqual({ version: 0, data: { steps: { kind: "list", value: [] }, freezer: { kind: "map", value: {} }, session: { kind: "value", value: { startedAt: null }, unset: true } } });
  });
});
