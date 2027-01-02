import { afterEach, describe, expect, it } from "vitest";
import { decidedAppLists } from "../config.js";
import { searchApps } from "../search.js";
import { cleanResults, isAppSubPath, readResults } from "../search-results.js";
import { runtimeHarness } from "./runtime-harness.js";

/** Search in real workers: what an app answers, and that no search can hold up the others or harm its app. */

type Harness = ReturnType<typeof runtimeHarness>;
const made: Harness[] = [];

function harness(options?: Parameters<typeof runtimeHarness>[0]): Harness {
  const one = runtimeHarness(options);
  made.push(one);
  return one;
}

afterEach(async () => {
  for (const one of made.splice(0)) await one.close();
});

const PANTRY = `
import { shared } from "@hundredfold/app"
export const jars = shared.map("jars")
export const meta = { name: "Pantry" }
export const server = { async stock({ name }) { await jars.set(name, 1); return null } }
export async function search(query) {
  return jars.entries().filter(([name]) => name.includes(query)).map(([name]) => ({ id: name, title: name, path: "/jars/" + name }))
}
`;

/** Answers only once its signal is aborted, and remembers that it was. */
const SLOW = `
let started = 0
let aborted = 0
export const meta = { name: "Slow" }
export const server = { async seen() { return { started, aborted } } }
export async function search(query, ctx) {
  started += 1
  return new Promise((resolve) => ctx.signal.addEventListener("abort", () => { aborted += 1; resolve([{ id: "late", title: "late" }]) }))
}
`;

const THROWS = `
export const meta = { name: "Broken" }
export async function search() { throw new Error("index is gone") }
`;

/** The first search starts the worker; the budget is for a warm one, so tests warm it with a generous one. */
async function warm(h: Harness): Promise<void> {
  await h.runtime.start();
  await searchApps(h.runtime, "warm-up", 1_000);
}

/**
 * A search's budget also covers reading the app's files before it is asked, and a busy machine can outlast a short
 * budget there. So a search cut off that early proves nothing: ask with a budget below a call's deadline, which ends
 * nothing, until one search has reached the app; only then test what the short budgets do.
 */
async function untilAsked(h: Harness): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    if ((await h.call("slow", "seen")).started > 0) return;
    if (attempt === 50) throw new Error("the slow app was never asked a search");
    await searchApps(h.runtime, "x", 200);
  }
}

const byApp = async (h: Harness, query: string, budgetMs?: number) => Object.fromEntries((await searchApps(h.runtime, query, budgetMs)).map((group) => [group.appId, group]));

describe("searching apps", () => {
  it("answers with each app's results under its name, from the app's shared data", async () => {
    const h = harness();
    h.put("pantry", { "app.ts": PANTRY });
    await warm(h);
    await h.call("pantry", "stock", { name: "rice" });
    await expect(byApp(h, "ric", 5_000)).resolves.toEqual({
      pantry: { appId: "pantry", name: "Pantry", results: [{ id: "rice", title: "rice", path: "/jars/rice" }] },
    });
  });

  it("leaves a slow and a throwing app out without delaying the others, and aborts the slow one's signal", async () => {
    const h = harness();
    h.put("pantry", { "app.ts": PANTRY });
    h.put("slow", { "app.ts": SLOW });
    h.put("broken", { "app.ts": THROWS });
    await warm(h);
    await h.call("pantry", "stock", { name: "rice" });
    const before = Date.now();
    const found = await byApp(h, "ric");
    expect(Date.now() - before).toBeLessThan(600);
    expect(Object.keys(found)).toEqual(["pantry"]);
    // The same worker still, told to stop: its module state counts both searches and both aborts.
    await expect(h.call("slow", "seen")).resolves.toEqual({ started: 2, aborted: 2 });
  });

  it("costs one budget for ten slow apps, not ten", async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) h.put(`slow-${i}`, { "app.ts": SLOW });
    await h.runtime.start();
    const before = Date.now();
    await expect(searchApps(h.runtime, "x")).resolves.toEqual([]);
    expect(Date.now() - before).toBeLessThan(1_500);
  });

  it("never ends the worker or counts against the app, however often its search is too slow", { timeout: 20_000 }, async () => {
    const failures: unknown[] = [];
    // A cold start on a busy machine can outlast a short deadline, and a deadline that passes counts against the app, so
    // the deadline here leaves room for the worker to load. The searches below are cut off by their budgets, not by it.
    const CALL_MS = 3_000;
    const h = harness({ callTimeoutMs: CALL_MS });
    h.put("slow", { "app.ts": SLOW });
    await h.runtime.start();
    await h.call("slow", "seen");
    await untilAsked(h);
    for (let i = 0; i < 8; i++) failures.push(...(await searchApps(h.runtime, "x", 20)));
    // Longer than a call is allowed: a search has no deadline that ends the worker.
    await new Promise((resolve) => setTimeout(resolve, CALL_MS + 200));
    expect(failures).toEqual([]);
    expect(h.runtime.searchable()).toEqual([{ id: "slow", name: "Slow" }]);
    const seen = await h.call("slow", "seen");
    expect(seen.started).toBeGreaterThanOrEqual(1);
    expect(seen.aborted).toBe(seen.started);
  });

  it("does not ask an app that is off, does not load, or has no search", async () => {
    const h = harness();
    h.put("off", { "app.ts": PANTRY });
    h.put("bare", { "app.ts": `export const server = { async one() { return 1 } }` });
    h.put("wrong", { "app.ts": `export const server = { async help() { return 1 } }\nexport async function search() { return [] }` });
    h.config.apps = decidedAppLists(h.config.apps, "off", false);
    await h.runtime.start();
    expect(h.runtime.searchable().map((app) => app.id)).toEqual([]);
    await expect(searchApps(h.runtime, "x")).resolves.toEqual([]);
  });

  it("skips an app that has become unstable", async () => {
    const h = harness({ callTimeoutMs: 100 });
    h.put("spin", { "app.ts": `export const server = { async spin() { for (;;) {} } }\nexport async function search() { return [] }` });
    await h.runtime.start();
    for (let i = 0; i < 5; i++) await h.call("spin", "spin").catch(() => {});
    expect(h.runtime.searchable()).toEqual([]);
  });
});

describe("a search still running", () => {
  /** Never settles, and ignores its signal. Its background task stops when asked. */
  const DEAF = `
export const meta = { name: "Deaf" }
export const server = { async ping() { return "pong" } }
export async function search() { return new Promise(() => {}) }
export const background = { async start(ctx) { await ctx.sleep(Infinity) } }
`;

  it("does not hold up turning its app off, and settles when the worker ends", async () => {
    const h = harness({ stopTimeoutMs: 30_000 });
    h.put("deaf", { "app.ts": DEAF });
    await h.runtime.start();
    await h.call("deaf", "ping");
    const searching = searchApps(h.runtime, "anything", 60_000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const before = Date.now();
    h.config.apps = decidedAppLists(h.config.apps, "deaf", false);
    await h.runtime.reconcile();
    await expect(searching).resolves.toEqual([]);
    expect(Date.now() - before).toBeLessThan(5_000);
  });
});

describe("a search past a call's deadline", () => {
  const DEADLINE_MS = 2_000;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Loops for ever for the query "stuck", answers late for any other. */
  const LOOPS = `
let searches = 0
export const meta = { name: "Loops" }
export const server = { async seen() { return searches } }
export async function search(query) {
  searches += 1
  if (query === "stuck") for (;;) {}
  await new Promise((resolve) => setTimeout(resolve, 500))
  return []
}
`;

  it("ends nothing for one that finishes late but in time", async () => {
    const h = harness({ callTimeoutMs: DEADLINE_MS });
    h.put("loops", { "app.ts": LOOPS });
    await h.runtime.start();
    await h.call("loops", "seen");
    await expect(searchApps(h.runtime, "late")).resolves.toEqual([]);
    await wait(DEADLINE_MS + 500);
    // The same worker: its count is still there.
    await expect(h.call("loops", "seen")).resolves.toBe(1);
  });

  it("ends the worker over an endless loop, and the next call works", async () => {
    const h = harness({ callTimeoutMs: DEADLINE_MS });
    h.put("loops", { "app.ts": LOOPS });
    await h.runtime.start();
    await h.call("loops", "seen");
    await expect(searchApps(h.runtime, "stuck")).resolves.toEqual([]);
    await wait(DEADLINE_MS + 500);
    await expect(h.call("loops", "seen")).resolves.toBe(0);
  });

  it("counts several stuck on one worker as one timeout, and five timeouts as unstable", async () => {
    const h = harness({ callTimeoutMs: DEADLINE_MS });
    h.put("loops", { "app.ts": LOOPS });
    await h.runtime.start();
    await h.call("loops", "seen");
    await Promise.all(Array.from({ length: 5 }, () => searchApps(h.runtime, "stuck")));
    await wait(DEADLINE_MS + 500);
    expect(h.runtime.searchable()).toHaveLength(1);
    for (let i = 0; i < 4; i++) {
      await h.call("loops", "seen");
      await searchApps(h.runtime, "stuck");
      await wait(DEADLINE_MS + 200);
    }
    expect(h.runtime.searchable()).toEqual([]);
  }, 60_000);

  it("fires a timer it caught again, with the same fireId", async () => {
    const h = harness({ callTimeoutMs: DEADLINE_MS });
    h.put("timed", {
      "app.ts": `
export const server = {
  async arm(_input, ctx) { await ctx.timers.after(200, "tick") },
  async runs(_input, ctx) { return (await ctx.storage.get("runs")) ?? [] },
  async tick(_input, ctx) {
    const runs = [...((await ctx.storage.get("runs")) ?? []), ctx.caller.fireId]
    await ctx.storage.set("runs", runs)
    if (runs.length === 1) await new Promise(() => {})
  },
}
export async function search() {
  await new Promise((resolve) => setTimeout(resolve, 800))
  for (;;) {}
}
`,
    });
    await h.runtime.start();
    await h.call("timed", "arm");
    // Asked before the timer fires, so the search's deadline is the earlier one.
    await searchApps(h.runtime, "stuck");
    await wait(DEADLINE_MS + 1_000);
    const runs: string[] = await h.call("timed", "runs");
    expect(runs).toHaveLength(2);
    expect(runs[1]).toBe(runs[0]);
  });
});

describe("what an app's search returns", () => {
  it("does not leave half a character where it cuts", () => {
    const [cut] = cleanResults([{ id: "a", title: "x".repeat(199) + "😀" }]);
    expect(cut!.title).toBe("x".repeat(199));
  });

  it("keeps ten well-formed results and cuts their text", () => {
    const rows = [
      null,
      "text",
      { id: 1, title: "number id" },
      { id: "no-title" },
      { id: "x".repeat(201), title: "long id" },
      ...Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, title: "t".repeat(500), subtitle: "s".repeat(500), extra: "dropped" })),
    ];
    const results = cleanResults(rows);
    expect(results).toHaveLength(10);
    expect(results[0]).toEqual({ id: "r0", title: "t".repeat(200), subtitle: "s".repeat(300) });
  });

  it("is nothing when the answer is not a list, or too large to read", () => {
    expect(cleanResults({ id: "a", title: "b" })).toEqual([]);
    expect(readResults("not json")).toBeNull();
    expect(readResults(JSON.stringify("x".repeat(200_000)))).toBeNull();
  });

  it.each(["/", "/jars/rice", "jars/rice", "/day?on=monday#top", "/a..b/c"])("keeps the path %s", (path) => {
    expect(cleanResults([{ id: "a", title: "b", path }])[0]!.path).toBe(path);
  });

  it.each([
    "//host.example/x",
    "/\\host.example",
    "\\\\host.example",
    "..",
    "/../settings",
    "/a/../../settings",
    "/%2e%2e/settings",
    "/a%2f..%2f..",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "https://host.example/x",
    "data:text/html,x",
    " //host.example",
    "/\t/host.example",
    "/%",
  ])("drops the path %j, and keeps the result", (path) => {
    expect(isAppSubPath(path)).toBe(false);
    expect(cleanResults([{ id: "a", title: "b", path }])).toEqual([{ id: "a", title: "b" }]);
  });
});
