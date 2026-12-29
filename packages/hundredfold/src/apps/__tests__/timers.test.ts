import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initDb } from "../../shared/db.js";
import { decidedAppLists } from "../config.js";
import { appStorage } from "../storage.js";
import { claimFiring, insertTimer, LATEST_FIRED_SQL, MAX_ARMED_TIMERS, timerWarnings } from "../timer-store.js";
import { fakeClock } from "./fake-clock.js";
import { runtimeHarness, until } from "./runtime-harness.js";

/** Timers against real workers (research R3, R6; spec Decision 11), on a clock the test moves. */

type Harness = ReturnType<typeof runtimeHarness>;
const made: Harness[] = [];

afterEach(async () => {
  for (const one of made.splice(0)) await one.close();
  initDb().exec("DELETE FROM app_timers; DELETE FROM app_kv");
});

/** An app whose timer functions write down every run, and whose other functions arm them. */
const APP = `
import { internal } from "@hundredfold/app"
const note = async (ctx, input) => {
  const seen = (await ctx.storage.get("runs")) ?? 0
  await ctx.storage.set("runs", seen + 1)
  await ctx.storage.set("run:" + String(seen).padStart(3, "0"), { input, caller: ctx.caller })
  return seen
}
const never = () => new Promise(() => {})
export const server = {
  async at({ when, fn, payload, key }, ctx) { return ctx.timers.at(new Date(when), fn, payload, { key }) },
  async after({ ms, fn, payload, key }, ctx) { return ctx.timers.after(ms, fn, payload, { key }) },
  async cancel({ key }, ctx) { return ctx.timers.cancel(key) },
  async list(_input, ctx) { return ctx.timers.list() },
  async stuck(_input, ctx) { await ctx.storage.set("stuck", true); await never() },
  ring: internal(async (input, ctx) => { await note(ctx, input) }),
  boom: internal(async (input, ctx) => { await note(ctx, input); throw new Error("no such step") }),
  hang: internal(async (input, ctx) => { await note(ctx, input); await never() }),
  once: internal(async (input, ctx) => { if ((await note(ctx, input)) === 0) await never() }),
  dies: internal(async (input, ctx) => { await note(ctx, input); process.exit(3) }),
  again: internal(async (input, ctx) => { await note(ctx, input); await ctx.timers.after(60000, "again", input, { key: "again" }) }),
  rearms: internal(async (input, ctx) => {
    const seen = await note(ctx, input)
    await ctx.timers.after(60000, "rearms", input, { key: "rearms" })
    if (seen === 0) process.exit(3)
  }),
  unsets: internal(async (input, ctx) => { await note(ctx, input); await ctx.storage.set("cancelled", await ctx.timers.cancel("unsets")) }),
}
`;

interface Run {
  input: unknown;
  caller: { kind: string; timerKey: string; fireId: string; dueAt: number; lateMs: number; origin?: unknown };
}

const runs = (id: string): Run[] => {
  const store = appStorage(id);
  return store.keys().filter((key) => key.startsWith("run:")).map((key) => store.get(key) as Run);
};

const rows = (id: string) =>
  initDb().prepare("SELECT key, fn, status, error, fire_id AS fireId FROM app_timers WHERE app_id = ? ORDER BY due_at, key").all(id) as Array<{ key: string; fn: string; status: string; error: string | null; fireId: string | null }>;

/** Let anything that was going to happen, happen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 300));

async function harness(options: Parameters<typeof runtimeHarness>[0] = {}, files: Record<string, string> = { "app.ts": APP }) {
  const clock = fakeClock();
  const h = runtimeHarness({ clock, ...options });
  made.push(h);
  h.put("pot", files);
  await h.runtime.start();
  const enable = async (on: boolean) => {
    h.config.apps = decidedAppLists(h.config.apps, "pot", on);
    await h.runtime.decided("pot", on);
  };
  const reboot = () => h.restart({ clock });
  return Object.assign(h, { clock, enable, reboot, arm: (input: object) => h.call("pot", "after", input) });
}

describe("a timer", () => {
  it("fires once when due, with its key, payload and who set it", async () => {
    const h = await harness();
    const armed = await h.call("pot", "after", { ms: 60_000, fn: "ring", payload: { step: "a" }, key: "step:a" }, { kind: "cli", sessionId: "s-1" });
    expect(armed).toEqual({ key: "step:a", fn: "ring", dueAt: h.clock.now() + 60_000, payload: { step: "a" }, origin: { kind: "cli", sessionId: "s-1" } });
    h.clock.advance(59_999);
    await quiet();
    expect(runs("pot")).toHaveLength(0);
    h.clock.advance(1);
    await until(() => rows("pot")[0]?.status === "fired");
    h.clock.advance(120_000);
    await quiet();
    expect(runs("pot")).toEqual([
      { input: { step: "a" }, caller: { kind: "timer", timerKey: "step:a", fireId: rows("pot")[0]!.fireId, dueAt: armed.dueAt, lateMs: 0, origin: { kind: "cli", sessionId: "s-1" } } },
    ]);
  });

  it("fires within a second of its time on the real clock", async () => {
    const h = await harness({ clock: undefined });
    await h.arm({ ms: 300, fn: "ring" });
    await until(() => runs("pot").length === 1);
    expect(runs("pot")[0]!.caller.lateMs).toBeLessThan(1000);
  });

  it("fires both of two due at once", async () => {
    const h = await harness();
    const when = h.clock.now() + 1000;
    await h.call("pot", "at", { when, fn: "ring", payload: 1, key: "one" });
    await h.call("pot", "at", { when, fn: "ring", payload: 2, key: "two" });
    h.clock.advance(1000);
    await until(() => rows("pot").every((row) => row.status === "fired"));
    // Both write through the same counter, so only the rows say there were two.
    expect(rows("pot")).toHaveLength(2);
  });

  it("is replaced by another of the same key, cancelled by key and listed while armed", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "ring", payload: 1, key: "k" });
    await h.arm({ ms: 2000, fn: "ring", payload: 2, key: "k" });
    const made2 = await h.arm({ ms: 3000, fn: "ring" });
    expect((await h.call("pot", "list")).map((timer: { key: string }) => timer.key)).toEqual(["k", made2.key]);
    await expect(h.call("pot", "cancel", { key: made2.key })).resolves.toBe(true);
    await expect(h.call("pot", "cancel", { key: made2.key })).resolves.toBe(false);
    h.clock.advance(5000);
    await until(() => runs("pot").length === 1);
    await quiet();
    expect(runs("pot").map((run) => run.input)).toEqual([2]);
  });

  it("can set its own successor under the same key while it runs", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "again", key: "again" });
    h.clock.advance(1000);
    await until(() => rows("pot").map((row) => row.status).join() === "fired,armed");
  });

  it("is refused for a function the app does not have, and past the cap", async () => {
    const h = await harness();
    await expect(h.arm({ ms: 1, fn: "nope" })).rejects.toThrow('there is no server function "nope"');
    for (let i = 0; i < MAX_ARMED_TIMERS; i++) insertTimer("pot", { key: `k${i}`, fn: "ring", dueAt: h.clock.now() + 3_600_000 }, h.clock.now());
    await expect(h.arm({ ms: 3_600_000, fn: "ring", key: "one-more" })).rejects.toThrow(`at most ${MAX_ARMED_TIMERS} armed timers`);
    // Replacing one is not one more.
    await expect(h.arm({ ms: 3_600_000, fn: "ring", key: "k0" })).resolves.toMatchObject({ key: "k0" });
  });

  it("that throws is done, not retried, and said on the app's row", async () => {
    const h = await harness();
    await h.arm({ ms: 1, fn: "boom" });
    h.clock.advance(1);
    await until(() => rows("pot")[0]?.status === "fired");
    h.clock.advance(60_000);
    await quiet();
    expect(runs("pot")).toHaveLength(1);
    expect(rows("pot")[0]!.error).toContain("no such step");
    const [row] = await h.runtime.list();
    expect(row!.warnings).toEqual([expect.stringContaining('timer "boom" failed: no such step')]);
  });

  it("whose own call times out is done, with `timeout`, and not retried", async () => {
    const h = await harness({ callTimeoutMs: 1000 });
    await h.arm({ ms: 1, fn: "hang" });
    h.clock.advance(1);
    await until(() => rows("pot")[0]?.status === "fired");
    h.clock.advance(60_000);
    await quiet();
    expect(rows("pot")[0]!.error).toBe("timeout");
    expect(runs("pot")).toHaveLength(1);
  });

  it("is gone when the app's data is deleted", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "ring" });
    await h.runtime.deleteData("pot");
    expect(rows("pot")).toEqual([]);
    h.clock.advance(5000);
    await quiet();
    expect(runs("pot")).toHaveLength(0);
  });
});

describe("a timer due while its app cannot run", () => {
  it("stays armed while the app is off, and fires late when it is on again", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "ring" });
    await h.enable(false);
    h.clock.advance(61_000);
    await quiet();
    expect(rows("pot")).toMatchObject([{ status: "armed" }]);
    expect(h.runtime.listTimers("pot")).toHaveLength(1);
    await h.enable(true);
    await until(() => rows("pot")[0]?.status === "fired");
    expect(runs("pot")[0]!.caller.lateMs).toBe(60_000);
  });

  it("is held while app.tsx is broken, and fires with the same payload once it is fixed", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "ring", payload: { n: 7 } });
    h.put("pot", { "app.ts": "export const server = {" });
    await h.runtime.refresh(["pot"]);
    h.clock.advance(5000);
    await quiet();
    expect(rows("pot")).toMatchObject([{ status: "armed" }]);
    h.put("pot", { "app.ts": `${APP}\n// fixed` });
    await h.runtime.refresh(["pot"]);
    await until(() => rows("pot")[0]?.status === "fired");
    expect(runs("pot")).toMatchObject([{ input: { n: 7 }, caller: { lateMs: 4000 } }]);
  });

  it("is held when the app builds but does not load, keeping its fire id", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "ring" });
    h.put("pot", { "app.ts": `${APP}\nconst broken = JSON.parse("{")` });
    await h.runtime.refresh(["pot"]);
    h.clock.advance(1000);
    await until(() => rows("pot")[0]?.fireId !== null);
    await quiet();
    const [held] = rows("pot");
    expect(held).toMatchObject({ status: "firing", error: null });
    h.put("pot", { "app.ts": APP });
    await h.runtime.refresh(["pot"]);
    await until(() => rows("pot")[0]?.status === "fired");
    expect(runs("pot")[0]!.caller.fireId).toBe(held!.fireId);
  });

  it("whose app was slow to load once is tried again after a while", async () => {
    // Loading takes past the deadline only while the flag is there, and takes it away.
    const flag = path.join(os.tmpdir(), `hundredfold-slow-load-${process.pid}`);
    const app = `const fs = process.getBuiltinModule("node:fs")
if (fs.existsSync(${JSON.stringify(flag)})) {
  fs.rmSync(${JSON.stringify(flag)})
  await new Promise((resolve) => setTimeout(resolve, 60000))
}
${APP}`;
    const h = await harness({ callTimeoutMs: 3000 }, { "app.ts": app });
    await h.arm({ ms: 60_000, fn: "ring" });
    await h.reboot();
    fs.writeFileSync(flag, "");
    h.clock.advance(60_000);
    await until(() => !fs.existsSync(flag));
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(rows("pot")).toMatchObject([{ status: "firing" }]);
    expect(runs("pot")).toHaveLength(0);
    await until(() => {
      h.clock.advance(1000);
      return rows("pot")[0]?.status === "fired";
    }, 20_000);
    expect(runs("pot")).toHaveLength(1);
  }, 40_000);

  it("is held while the app is unstable", async () => {
    const h = await harness({ callTimeoutMs: 300 });
    await h.arm({ ms: 1000, fn: "ring" });
    for (let i = 0; i < 5; i++) await h.call("pot", "stuck").catch(() => {});
    h.clock.advance(30_000);
    await quiet();
    expect(rows("pot")).toMatchObject([{ status: "armed" }]);
    await h.enable(true);
    await until(() => rows("pot")[0]?.status === "fired");
  });

  it("that was already firing waits too, and runs again with the same fire id", async () => {
    const h = await harness({ stopTimeoutMs: 100 });
    await h.arm({ ms: 1, fn: "once" });
    h.clock.advance(1);
    await until(() => runs("pot").length === 1);
    await h.enable(false);
    h.clock.advance(60_000);
    await quiet();
    expect(rows("pot")).toMatchObject([{ status: "firing" }]);
    expect(runs("pot")).toHaveLength(1);
    await h.enable(true);
    await until(() => rows("pot")[0]?.status === "fired");
    expect(runs("pot").map((run) => run.caller.fireId)).toEqual([rows("pot")[0]!.fireId, rows("pot")[0]!.fireId]);
  });
});

/** A row as a crash leaves it: claimed to fire, and nothing running it. */
function interrupted(h: Awaited<ReturnType<typeof harness>>, key: string): void {
  const now = h.clock.now();
  insertTimer("pot", { key, fn: "ring", payload: "old", dueAt: now }, now);
  claimFiring(idOf(key, "armed"));
}

const idOf = (key: string, status: string) =>
  initDb().prepare("SELECT id FROM app_timers WHERE app_id = 'pot' AND key = ? AND status = ?").pluck().get(key, status) as string;

describe("cancelling and replacing around a firing", () => {
  it("lists one that waits to fire again beside the armed one of its key, and one cancel removes both", async () => {
    const h = await harness();
    // Armed first: setting a timer also delivers whatever is waiting.
    await h.arm({ ms: 60_000, fn: "ring", key: "other" });
    interrupted(h, "k");
    // Under one key only by way of a crash: a set would have replaced the waiting one.
    insertTimer("pot", { key: "k", fn: "ring", payload: "next", dueAt: h.clock.now() + 90_000 }, h.clock.now(), new Set([idOf("k", "firing")]));
    const listed = await h.call("pot", "list");
    expect(listed.map((timer: { key: string; interrupted?: true }) => [timer.key, timer.interrupted])).toEqual([["k", true], ["other", undefined], ["k", undefined]]);
    expect(h.runtime.listTimers("pot")).toEqual(listed);
    await expect(h.call("pot", "cancel", { key: "k" })).resolves.toBe(true);
    expect((await h.call("pot", "list")).map((timer: { key: string }) => timer.key)).toEqual(["other"]);
  });

  it("cancels one that was interrupted and waits to fire again", async () => {
    const h = await harness();
    interrupted(h, "k");
    await expect(h.call("pot", "cancel", { key: "k" })).resolves.toBe(true);
    await h.reboot();
    await quiet();
    expect(rows("pot")).toMatchObject([{ status: "cancelled" }]);
    expect(runs("pot")).toHaveLength(0);
  });

  it("replaces one that waits to fire again with a timer set by another call", async () => {
    const h = await harness();
    interrupted(h, "k");
    await h.arm({ ms: 1000, fn: "ring", payload: "new", key: "k" });
    h.clock.advance(1000);
    await until(() => runs("pot").length === 1);
    await quiet();
    expect(runs("pot").map((run) => run.input)).toEqual(["new"]);
    expect(rows("pot").map((row) => row.status).sort()).toEqual(["cancelled", "fired"]);
  });

  it("leaves a call that is running alone", async () => {
    const h = await harness({ stopTimeoutMs: 100 });
    await h.arm({ ms: 1, fn: "hang", key: "k" });
    h.clock.advance(1);
    await until(() => runs("pot").length === 1);
    await expect(h.call("pot", "list")).resolves.toEqual([]);
    await expect(h.call("pot", "cancel", { key: "k" })).resolves.toBe(false);
    await h.arm({ ms: 60_000, fn: "ring", key: "k" });
    expect(rows("pot").map((row) => row.status)).toEqual(["firing", "armed"]);
  });

  it("finishes a firing that cancels its own key", async () => {
    const h = await harness();
    await h.arm({ ms: 1, fn: "unsets", key: "unsets" });
    h.clock.advance(1);
    await until(() => rows("pot")[0]?.status === "fired");
    expect(appStorage("pot").get("cancelled")).toBe(false);
  });

  it("keeps one armed timer when a firing that set its successor crashes and runs again", async () => {
    const h = await harness();
    await h.arm({ ms: 1, fn: "rearms", key: "rearms" });
    h.clock.advance(1);
    await until(() => rows("pot").some((row) => row.status === "fired"));
    expect(runs("pot")).toHaveLength(2);
    expect(new Set(runs("pot").map((run) => run.caller.fireId)).size).toBe(1);
    // The first successor was replaced by the second run's.
    expect(rows("pot").map((row) => row.status).sort()).toEqual(["armed", "cancelled", "fired"]);
  });
});

describe("a restart", () => {
  it("fires what came due while the gateway was down, saying how late", async () => {
    const h = await harness();
    await h.arm({ ms: 1000, fn: "ring" });
    await h.runtime.stop();
    h.clock.advance(10_000);
    await h.reboot();
    await until(() => rows("pot")[0]?.status === "fired");
    expect(runs("pot")[0]!.caller.lateMs).toBe(9000);
  });

  it("runs a firing the shutdown interrupted again, with the same fire id", async () => {
    const h = await harness({ stopTimeoutMs: 100 });
    await h.arm({ ms: 1, fn: "once" });
    h.clock.advance(1);
    await until(() => runs("pot").length === 1);
    await h.runtime.stop();
    expect(rows("pot")).toMatchObject([{ status: "firing", error: null }]);
    await h.reboot();
    await until(() => rows("pot")[0]?.status === "fired");
    expect(runs("pot").map((run) => run.caller.fireId)).toEqual([rows("pot")[0]!.fireId, rows("pot")[0]!.fireId]);
  });
});

describe("a worker that stops under a firing", () => {
  it("for another call's timeout runs it again with the same fire id", async () => {
    const h = await harness({ callTimeoutMs: 3000 });
    await h.arm({ ms: 30_000, fn: "once" });
    const stuck = h.call("pot", "stuck").catch((err: unknown) => err);
    // The stuck call is in the worker first, so its deadline is the one that ends it.
    await until(() => appStorage("pot").get("stuck") === true);
    h.clock.advance(30_000);
    await until(() => runs("pot").length === 1);
    await stuck;
    await until(() => rows("pot")[0]?.status === "fired");
    expect(rows("pot")[0]!.error).toBeNull();
    expect(new Set(runs("pot").map((run) => run.caller.fireId)).size).toBe(1);
    expect(runs("pot")).toHaveLength(2);
  });

  it("by crashing runs it again three times, then gives up", async () => {
    const h = await harness();
    await h.arm({ ms: 1, fn: "dies" });
    h.clock.advance(1);
    await until(() => rows("pot")[0]?.status === "fired", 20_000);
    expect(rows("pot")[0]!.error).toBe("worker-stopped");
    expect(runs("pot")).toHaveLength(4);
    expect(new Set(runs("pot").map((run) => run.caller.fireId)).size).toBe(1);
  }, 30_000);
});

describe("old timers", () => {
  it("are pruned a week after they finished", async () => {
    const h = await harness();
    await h.arm({ ms: 1, fn: "ring", key: "done" });
    await h.arm({ ms: 60_000, fn: "ring", key: "dropped" });
    await h.call("pot", "cancel", { key: "dropped" });
    h.clock.advance(1);
    await until(() => rows("pot").some((row) => row.status === "fired"));
    h.clock.advance(8 * 24 * 60 * 60_000);
    await h.reboot();
    expect(rows("pot")).toEqual([]);
  });

  it("are pruned while the gateway runs, too", async () => {
    const h = await harness();
    await h.arm({ ms: 1, fn: "ring", key: "done" });
    h.clock.advance(1);
    await until(() => rows("pot")[0]?.status === "fired");
    h.clock.advance(8 * 24 * 60 * 60_000);
    await h.arm({ ms: 60_000, fn: "ring", key: "next" });
    expect(rows("pot").map((row) => row.key)).toEqual(["next"]);
  });

  it("are read for the app's row by seeking, however many there are", () => {
    const db = initDb();
    const add = db.prepare("INSERT INTO app_timers (id, app_id, key, fn, due_at, status, error, fired_at) VALUES (?, 'pot', 'k', ?, 0, 'fired', ?, ?)");
    add.run("a", "boom", "earlier", 1);
    add.run("b", "boom", null, 2);
    add.run("c", "ring", null, 1);
    add.run("d", "ring", "latest", 2);
    expect(timerWarnings("pot")).toEqual(['timer "ring" failed: latest']);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${LATEST_FIRED_SQL}`).all({ appId: "pot" }) as Array<{ detail: string }>;
    const reads = plan.map((step) => step.detail).filter((detail) => /app_timers|SCAN t\b|SEARCH t\b/.test(detail));
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(read).toMatch(/^SEARCH .*(app_timers_fired|INTEGER PRIMARY KEY)/);
  });
});
