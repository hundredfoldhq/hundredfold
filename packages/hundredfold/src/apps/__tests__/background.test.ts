import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../shared/logger.js";
import { decidedAppLists } from "../config.js";
import { appStorage } from "../storage.js";
import { runtimeHarness, until } from "./runtime-harness.js";

/** The background task (contract §7c, research R3), in real workers. */

type Harness = ReturnType<typeof runtimeHarness>;
const made: Harness[] = [];

function harness(options?: Parameters<typeof runtimeHarness>[0]): Harness {
  const one = runtimeHarness({ backgroundRestartBaseMs: 2, ...options });
  made.push(one);
  return one;
}

afterEach(async () => {
  for (const one of made.splice(0)) await one.close();
});

/** Storage is the gateway's, so it outlives each worker: what a test reads a task by. Each test has its own app id. */
const read = <T>(id: string, key: string) => appStorage(id).get(key) as T | undefined;
const starts = (id: string) => read<number>(id, "starts") ?? 0;

async function status(h: Harness, id: string) {
  return (await h.runtime.describe(id))!.background!;
}

const counted = (body: string) => `
export const settings = { name: { type: "text", label: "Name", default: "pot" } }
export const server = {
  async hang() { await new Promise(() => {}) },
}
export const background = {
  async start(ctx) {
    await ctx.storage.set("starts", ((await ctx.storage.get("starts")) ?? 0) + 1)
    ${body}
  },
}
`;

/** Ticks until stopped, then says so. */
const TICKING = counted(`
    await ctx.storage.set("caller", ctx.caller)
    while (!ctx.signal.aborted) {
      await ctx.storage.set("seen", ctx.settings.name)
      await ctx.sleep(10)
    }
    await ctx.storage.set("aborted", true)`);

/** Ticks whatever it is told. */
const DEAF = counted(`
    for (;;) {
      await ctx.storage.set("ticks", ((await ctx.storage.get("ticks")) ?? 0) + 1)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }`);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether nothing is ticking any more: a tick already on its way may still land just after the stop. */
async function stoppedTicking(id: string): Promise<boolean> {
  await wait(50);
  const before = read<number>(id, "ticks");
  await wait(100);
  return read<number>(id, "ticks") === before;
}

/** Both set a timer that says who it would answer. */
const ASKER = `
export const server = {
  async ring(label, ctx) { await ctx.storage.set("rang:" + label, { kind: ctx.caller.kind, origin: ctx.caller.origin ?? null }) },
}
export const webhooks = {
  async door(request, ctx) { await ctx.timers.after(0, "ring", "webhook") },
}
export const background = {
  async start(ctx) { await ctx.timers.after(0, "ring", "background") },
}
`;

describe("the background task", () => {
  it("sets a timer with nobody to answer, as a webhook does", async () => {
    const h = harness();
    h.put("bg-asker", { "app.ts": ASKER });
    await h.runtime.start();
    await h.runtime.webhook("bg-asker", "door", { method: "POST", headers: {}, query: {}, body: "" }, () => true);
    await until(() => read("bg-asker", "rang:webhook") !== undefined && read("bg-asker", "rang:background") !== undefined);
    expect(read("bg-asker", "rang:webhook")).toEqual({ kind: "timer", origin: null });
    expect(read("bg-asker", "rang:background")).toEqual({ kind: "timer", origin: null });
  });

  it("starts when the gateway does, as the background caller, and shows as running", async () => {
    const h = harness();
    h.put("bg-boot", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => read("bg-boot", "seen") === "pot");
    expect(read("bg-boot", "caller")).toEqual({ kind: "background" });
    expect(await status(h, "bg-boot")).toEqual({ state: "running", restarts: 0 });
  });

  it("is stopped through ctx.signal when the app is turned off, and starts again when it is turned on", async () => {
    const h = harness();
    h.put("bg-off", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => starts("bg-off") === 1);
    h.config.apps = decidedAppLists(h.config.apps, "bg-off", false);
    await h.runtime.decided("bg-off", false);
    expect(read("bg-off", "aborted")).toBe(true);
    expect(await status(h, "bg-off")).toEqual({ state: "stopped", restarts: 0 });
    h.config.apps = decidedAppLists(h.config.apps, "bg-off", true);
    await h.runtime.decided("bg-off", true);
    await until(() => starts("bg-off") === 2);
  });

  it("has its shared data again when the app is turned off and on", async () => {
    const h = harness();
    h.put("bg-shared", {
      "app.ts": `
import { shared } from "@hundredfold/app"
export const printer = shared.value("printer", { online: false })
export const background = {
  async start(ctx) {
    await printer.set({ online: !printer.get().online })
    await ctx.storage.set("starts", ((await ctx.storage.get("starts")) ?? 0) + 1)
    while (!ctx.signal.aborted) await ctx.sleep(10_000)
  },
}
`,
    });
    await h.runtime.start();
    await until(() => starts("bg-shared") === 1);
    for (const enabled of [false, true]) {
      h.config.apps = decidedAppLists(h.config.apps, "bg-shared", enabled);
      await h.runtime.decided("bg-shared", enabled);
    }
    await until(() => starts("bg-shared") === 2);
    expect(await status(h, "bg-shared")).toEqual({ state: "running", restarts: 0 });
  });

  it("stops when the config turns its app off, though the app was read before the change was acted on", async () => {
    const h = harness();
    h.put("bg-config", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => starts("bg-config") === 1);
    h.config.apps = decidedAppLists(h.config.apps, "bg-config", false);
    expect((await h.runtime.list())[0]).toMatchObject({ enabled: false, status: "disabled" });
    await h.runtime.reconcile();
    await until(() => read("bg-config", "aborted") === true);
    h.config.apps = decidedAppLists(h.config.apps, "bg-config", true);
    await h.runtime.list();
    await h.runtime.reconcile();
    await until(() => starts("bg-config") === 2);
  });

  it("is started again on new code after an edit", async () => {
    const h = harness();
    h.put("bg-edit", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => starts("bg-edit") === 1);
    h.put("bg-edit", { "app.ts": TICKING.replace('"seen", ctx.settings.name', '"seen", "edited"') });
    await h.runtime.refresh(["bg-edit"]);
    await until(() => read("bg-edit", "seen") === "edited" && read("bg-edit", "aborted") === true);
    expect(starts("bg-edit")).toBe(2);
  });

  it("reads settings saved while it runs, without a restart", async () => {
    const h = harness();
    h.put("bg-settings", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => read("bg-settings", "seen") === "pot");
    h.config.apps = { ...h.config.apps, settings: { "bg-settings": { name: "pan" } } };
    await h.runtime.reconcile();
    await until(() => read("bg-settings", "seen") === "pan");
    expect(starts("bg-settings")).toBe(1);
  });

  it("is left down after five restarts when it keeps crashing, and the row says why", async () => {
    const h = harness();
    h.put("bg-crash", { "app.ts": counted(`throw new Error("no printer")`) });
    await h.runtime.start();
    await until(() => starts("bg-crash") === 6);
    await until(() => h.events.length > 0);
    await wait(150);
    expect(starts("bg-crash")).toBe(6);
    expect(await status(h, "bg-crash")).toEqual({ state: "given-up", restarts: 5, error: "stayed down after 5 restarts: no printer" });
  });

  it("counts a start that returns while the app is on as a crash, and enabling again starts afresh", async () => {
    const h = harness();
    h.put("bg-returns", { "app.ts": counted("") });
    await h.runtime.start();
    await until(() => starts("bg-returns") === 6);
    await wait(100);
    expect((await status(h, "bg-returns")).error).toContain("returned while the app is still on");
    await h.runtime.decided("bg-returns", true);
    await until(() => starts("bg-returns") === 12);
  });

  it("waits out a task that ignores a stop for so long and no longer", async () => {
    const h = harness({ stopTimeoutMs: 200 });
    h.put("bg-deaf", { "app.ts": DEAF });
    await h.runtime.start();
    await until(() => (read<number>("bg-deaf", "ticks") ?? 0) > 2);
    const before = Date.now();
    h.config.apps = decidedAppLists(h.config.apps, "bg-deaf", false);
    await h.runtime.decided("bg-deaf", false);
    expect(Date.now() - before).toBeLessThan(2_000);
    expect(await stoppedTicking("bg-deaf")).toBe(true);
  });

  it("gives a deaf task no longer than a stop when an edit replaces it", async () => {
    const h = harness({ stopTimeoutMs: 200 });
    h.put("bg-replace", { "app.ts": DEAF });
    await h.runtime.start();
    await until(() => (read<number>("bg-replace", "ticks") ?? 0) > 2);
    h.put("bg-replace", { "app.ts": TICKING });
    await h.runtime.refresh(["bg-replace"]);
    await until(() => read("bg-replace", "seen") === "pot");
    await wait(300);
    expect(await stoppedTicking("bg-replace")).toBe(true);
  });

  it("is started again, and not counted, when another call ends its worker", async () => {
    const h = harness({ callTimeoutMs: 300 });
    h.put("bg-collateral", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => starts("bg-collateral") === 1);
    await expect(h.call("bg-collateral", "hang")).rejects.toMatchObject({ code: "timeout" });
    await until(() => starts("bg-collateral") === 2);
    expect(await status(h, "bg-collateral")).toEqual({ state: "running", restarts: 0 });
  });

  it("stops with the app when its workers keep crashing under it", async () => {
    const h = harness();
    h.put("bg-unstable", { "app.ts": counted(`setTimeout(() => { throw new Error("loose end") }, 5); await ctx.sleep(10_000)`) });
    await h.runtime.start();
    await until(() => starts("bg-unstable") === 5);
    await wait(200);
    expect(starts("bg-unstable")).toBe(5);
    expect((await h.runtime.describe("bg-unstable"))!.error).toBe("unstable");
    expect(await status(h, "bg-unstable")).toEqual({ state: "stopped", restarts: 0 });
  });

  it("is given a stop, and its stop(), when the gateway stops", async () => {
    const h = harness();
    h.put("bg-shutdown", { "app.ts": `
export const background = {
  async start(ctx) {
    globalThis.ctx = ctx
    await ctx.storage.set("starts", 1)
    while (!ctx.signal.aborted) await ctx.sleep(60_000)
  },
  async stop() { await globalThis.ctx.storage.set("released", true) },
}
` });
    await h.runtime.start();
    await until(() => starts("bg-shutdown") === 1);
    const before = Date.now();
    await h.runtime.stop();
    expect(Date.now() - before).toBeLessThan(1_500);
    expect(read("bg-shutdown", "released")).toBe(true);
  });

  it("starts again on the emptied data after its data is deleted", async () => {
    const h = harness();
    h.put("bg-purge", { "app.ts": TICKING });
    await h.runtime.start();
    await until(() => starts("bg-purge") === 1);
    await h.runtime.deleteData("bg-purge");
    await until(() => starts("bg-purge") === 1 && read("bg-purge", "seen") === "pot");
    expect((await status(h, "bg-purge")).state).toBe("running");
  });

  it("is started again after a purge, even when the app is read while it runs", async () => {
    const h = harness({ stopTimeoutMs: 300 });
    h.put("bg-purge-read", { "app.ts": DEAF });
    await h.runtime.start();
    await until(() => starts("bg-purge-read") === 1);
    const deletion = h.runtime.deleteData("bg-purge-read");
    await wait(50);
    await h.runtime.list();
    await deletion;
    await until(() => starts("bg-purge-read") === 1);
    expect((await status(h, "bg-purge-read")).state).toBe("running");
  });

  it("can sleep for longer than a timer holds", async () => {
    const h = harness();
    h.put("bg-forever", { "app.ts": counted(`await ctx.sleep(Infinity)`) });
    h.put("bg-month", { "app.ts": counted(`await ctx.sleep(30 * 24 * 60 * 60_000)`) });
    await h.runtime.start();
    await wait(500);
    for (const id of ["bg-forever", "bg-month"]) expect(await status(h, id)).toEqual({ state: "running", restarts: 0 });
  });

  it("reads settings saved while its worker was still loading", async () => {
    const h = harness();
    h.put("bg-slow", { "app.ts": `await new Promise((resolve) => setTimeout(resolve, 700))\n${TICKING}` });
    await h.runtime.start();
    await wait(100);
    h.config.apps = { ...h.config.apps, settings: { "bg-slow": { name: "pan" } } };
    await h.runtime.reconcile();
    await until(() => starts("bg-slow") === 1);
    await wait(200);
    expect(read("bg-slow", "seen")).toBe("pan");
  });

  it("is named in the log when it does not stop in time", async () => {
    const h = harness({ stopTimeoutMs: 200 });
    h.put("bg-logged", { "app.ts": DEAF });
    await h.runtime.start();
    await until(() => (read<number>("bg-logged", "ticks") ?? 0) > 2);
    const warn = vi.spyOn(logger, "warn");
    await h.runtime.decided("bg-logged", false);
    expect(warn.mock.calls.map(([line]) => line).filter((line) => line.includes("did not stop"))).toEqual([expect.stringContaining('App "bg-logged" background task did not stop within 0.')]);
    warn.mockRestore();
  });

  // The drain that replaces a worker must still carry out everything a finished call had queued for the gateway.
  for (const [writes, task] of [[3, ""], [2_000, ""], [2_000, DEAF]] as const) {
    it(`keeps ${writes} un-awaited writes through an edit${task ? ", a deaf task running beside them" : ""}`, async () => {
      const id = `bg-writes-${writes}-${task ? "deaf" : "alone"}`;
      const h = harness({ stopTimeoutMs: 200, callTimeoutMs: 10_000 });
      const job = `async job(_input, ctx) { await new Promise((resolve) => setTimeout(resolve, 600)); for (let n = 1; n <= ${writes}; n++) void ctx.storage.set("kept", n) }`;
      const source = task ? task.replace("async hang() { await new Promise(() => {}) },", job) : `export const server = { ${job} }`;
      h.put(id, { "app.ts": source });
      await h.runtime.start();
      const call = h.call(id, "job");
      await wait(200);
      h.put(id, { "app.ts": `${source}\n// edited` });
      await h.runtime.refresh([id]);
      await call;
      await until(() => read(id, "kept") === writes);
    });
  }

  it("is ended soon after a stop when it has its thread stuck and cannot answer", async () => {
    const h = harness({ stopTimeoutMs: 200 });
    h.put("bg-stuck", { "app.ts": counted(`await ctx.sleep(50); for (;;) {}`) });
    await h.runtime.start();
    await until(() => starts("bg-stuck") === 1);
    await wait(300);
    const warn = vi.spyOn(logger, "warn");
    h.put("bg-stuck", { "app.ts": TICKING });
    await h.runtime.refresh(["bg-stuck"]);
    // Far sooner than the 30 s a call on the old worker would be given.
    await until(() => warn.mock.calls.some(([line]) => line.includes("did not stop")), 5_000);
    warn.mockRestore();
  });

  it("does not start for an app that is off", async () => {
    const h = harness();
    h.put("bg-disabled", { "app.ts": TICKING });
    h.config.apps = decidedAppLists(h.config.apps, "bg-disabled", false);
    await h.runtime.start();
    await wait(200);
    expect(starts("bg-disabled")).toBe(0);
  });
});
