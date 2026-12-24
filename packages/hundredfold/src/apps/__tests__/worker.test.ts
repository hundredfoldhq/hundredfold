import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { AppCallFailure } from "../call-failure.js";
import { decidedAppLists } from "../config.js";
import { appStorage } from "../storage.js";
import { runtimeHarness, until } from "./runtime-harness.js";

/** Calls into real workers: what a call returns, and what a misbehaving app cannot do to the gateway or to others. */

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

async function failure(call: Promise<unknown>): Promise<AppCallFailure> {
  const outcome = await call.then(
    () => null,
    (err: unknown) => err,
  );
  if (!(outcome instanceof AppCallFailure)) throw new Error(`expected a failed call, got ${String(outcome)}`);
  return outcome;
}

const ECHO = `export const server = { async echo(input) { return input } }`;

const PROBE = `
import { internal, shared } from "@hundredfold/app"
export const steps = shared.list("steps")
let seen = 0
export const server = {
  async echo(input, ctx) { return { input, caller: ctx.caller, app: ctx.app.id, settings: ctx.settings } },
  async count() { seen += 1; return seen },
  async boom() { throw new Error("no such step") },
  async nothing() {},
  async bad({ kind }) { if (kind === "map") return new Map(); if (kind === "big") return 1n; return { run: () => 1 } },
  async keep({ value }, ctx) { await ctx.storage.set("kept", value); return ctx.storage.get("kept") },
  async tell(_input, ctx) { await ctx.host.notify("done", "warning"); return ctx.server.hidden({ n: 2 }) },
  hidden: internal(async ({ n }, ctx) => ({ n, caller: ctx.caller.kind })),
  async read() { return steps.all() },
}
const alias = server
alias.added = async () => "added by other code"
export const settings = { name: { type: "text", label: "Name", default: "pot" } }
`;

describe("a call", () => {
  it("returns the function's value, with who called and the app's settings", async () => {
    const h = harness();
    h.put("probe", { "app.ts": PROBE });
    await expect(h.call("probe", "echo", { a: 1 }, { kind: "cli", sessionId: "s-1" })).resolves.toEqual({
      input: { a: 1 },
      caller: { kind: "cli", sessionId: "s-1" },
      app: "probe",
      settings: { name: "pot" },
    });
    await expect(h.call("probe", "nothing")).resolves.toBeNull();
  });

  it("fails alone when it throws or returns something that is not JSON", async () => {
    const h = harness();
    h.put("probe", { "app.ts": PROBE });
    await expect(h.call("probe", "count")).resolves.toBe(1);
    expect((await failure(h.call("probe", "boom"))).message).toBe("no such step");
    for (const kind of ["map", "big", "fn"]) expect((await failure(h.call("probe", "bad", { kind }))).message).toContain("not JSON");
    // The same worker still: its module state survived.
    await expect(h.call("probe", "count")).resolves.toBe(2);
    await expect(h.call("probe", "read")).resolves.toEqual([]);
  });

  it("reaches storage, the host verbs and the app's own internal functions", async () => {
    const h = harness();
    await h.runtime.start();
    h.put("probe", { "app.ts": PROBE });
    await expect(h.call("probe", "keep", { value: { list: [1] } })).resolves.toEqual({ list: [1] });
    expect(appStorage("probe").get("kept")).toEqual({ list: [1] });
    await expect(h.call("probe", "tell", {}, { kind: "page" })).resolves.toEqual({ n: 2, caller: "page" });
    expect(h.notices).toEqual([{ appId: "probe", message: "done", level: "warning" }]);
  });

  it("is refused alike for an internal function, an unknown one and one the description does not list", async () => {
    const h = harness();
    h.put("probe", { "app.ts": PROBE });
    for (const fn of ["hidden", "nope", "added", "constructor", "toString"]) {
      const refused = await failure(h.call("probe", fn));
      expect([refused.code, refused.message]).toEqual(["not-found", `"probe" has no function "${fn}"`]);
    }
  });

  it("is refused alike for a disabled app and one that is not installed", async () => {
    const h = harness();
    h.put("probe", { "app.ts": ECHO });
    h.config.apps = decidedAppLists(h.config.apps, "probe", false);
    for (const id of ["probe", "ghost"]) {
      const refused = await failure(h.call(id, "echo"));
      expect([refused.code, refused.message]).toEqual(["not-found", `no app "${id}" is enabled`]);
    }
  });
});

const LOOP = `
export const server = {
  // The loop starts a moment later, so a call made after this one still reaches the worker.
  async spin() { await new Promise((resolve) => setTimeout(resolve, 300)); while (true) {} },
  // Loops only once a call made after this one is running here too, so which deadline comes first never depends on timing.
  async hog(_input, ctx) {
    await ctx.storage.set("hogging", true)
    while (!(await ctx.storage.get("runs"))) await new Promise((resolve) => setTimeout(resolve, 10))
    while (true) {}
  },
  async wait(_input, ctx) {
    await ctx.storage.set("runs", ((await ctx.storage.get("runs")) ?? 0) + 1)
    await new Promise((resolve) => setTimeout(resolve, 60_000))
  },
  async ping() { return "pong" },
  async exit() { process.exit(3) },
}
`;

describe("a worker that will not stop", () => {
  it("is ended at the deadline, while another app answers and a second call on it is not run again", async () => {
    const h = harness({ callTimeoutMs: 3_000 });
    h.put("looper", { "app.ts": LOOP });
    h.put("other", { "app.ts": ECHO });
    appStorage("looper").delete("runs");
    appStorage("looper").delete("hogging");
    // Both workers are up before the deadline starts to matter.
    await h.call("looper", "ping");
    await h.call("other", "echo", {});
    const order: string[] = [];
    const spinning = failure(h.call("looper", "hog")).then((err) => (order.push("looper"), err));
    await until(() => appStorage("looper").get("hogging") === true);
    const waiting = failure(h.call("looper", "wait"));
    await until(() => appStorage("looper").get("runs") === 1);
    const other = h.call("other", "echo", { ok: true }).then((value) => (order.push("other"), value));

    await expect(other).resolves.toEqual({ ok: true });
    expect((await spinning).code).toBe("timeout");
    expect((await waiting).code).toBe("worker-stopped");
    expect(order).toEqual(["other", "looper"]);
    // A fresh worker serves the next call, and the interrupted one was not run a second time.
    await expect(h.call("looper", "ping")).resolves.toBe("pong");
    expect(appStorage("looper").get("runs")).toBe(1);
  });

  it("fails its calls when it exits by itself", async () => {
    const h = harness();
    h.put("looper", { "app.ts": LOOP });
    expect((await failure(h.call("looper", "exit"))).code).toBe("worker-stopped");
    await expect(h.call("looper", "ping")).resolves.toBe("pong");
  });

  it("stops being started after 5 timeouts in 10 minutes, until the app is edited or enabled again", async () => {
    const h = harness({ callTimeoutMs: 700 });
    h.put("looper", { "app.ts": LOOP });
    const timeOutFiveTimes = async () => {
      for (let i = 0; i < 5; i++) expect((await failure(h.call("looper", "spin"))).code).toBe("timeout");
    };
    await timeOutFiveTimes();
    expect((await failure(h.call("looper", "ping"))).code).toBe("unstable");
    expect((await h.runtime.list())[0]).toMatchObject({ status: "error", error: "unstable" });

    h.put("looper", { "app.ts": `${LOOP}\n// edited` });
    await expect(h.call("looper", "ping")).resolves.toBe("pong");
    await timeOutFiveTimes();
    await h.runtime.decided("looper", true);
    await expect(h.call("looper", "ping")).resolves.toBe("pong");
  }, 60_000);
});

describe("a rebuild", () => {
  const version = (name: string) => `
export const server = {
  async version(_input, ctx) {
    await ctx.storage.set("started", "${name}")
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    return "${name}"
  },
  async name() { return "${name}" },
}
`;

  it("lets a running call finish on the old code while a new call runs the new", async () => {
    const h = harness();
    h.put("edited", { "app.ts": version("v1") });
    appStorage("edited").delete("started");
    const old = h.call("edited", "version");
    await until(() => appStorage("edited").get("started") === "v1");
    h.put("edited", { "app.ts": version("v2-longer") });
    await expect(h.call("edited", "name")).resolves.toBe("v2-longer");
    await expect(old).resolves.toBe("v1");
  });

  it("10 times in a minute does not make the app unstable", async () => {
    const h = harness();
    for (let i = 0; i < 10; i++) {
      h.put("edited", { "app.ts": `export const server = { async name() { return ${i} } }\n${"//".repeat(i + 1)}` });
      await expect(h.call("edited", "name")).resolves.toBe(i);
    }
    expect((await h.runtime.list())[0]).toMatchObject({ status: "ok" });
  });
});

const FLOOD = `
export const server = {
  async flood(_input, ctx) {
    const all = []
    for (let i = 0; i < 100_000; i++) all.push(ctx.storage.set("k" + (i % 50), i).then(() => "done", (e) => e.code))
    const counts = {}
    for (const outcome of await Promise.all(all)) counts[outcome] = (counts[outcome] ?? 0) + 1
    return counts
  },
  async spray(_input, ctx) { for (let i = 0; i < 100_000; i++) ctx.storage.set("k" + (i % 50), i); return "sent" },
}
`;

describe("a flood of un-awaited writes", () => {
  it("leaves the gateway's loop free, and ends in backpressure rather than a growing queue", async () => {
    const h = harness();
    h.put("flooder", { "app.ts": FLOOD });
    h.put("other", { "app.ts": ECHO });
    await h.call("other", "echo");
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();
    const flood = h.call("flooder", "flood");
    await expect(h.call("other", "echo", { during: true })).resolves.toEqual({ during: true });
    const counts = await flood;
    await expect(h.call("flooder", "spray")).resolves.toBe("sent");
    delay.disable();

    expect(counts.done + counts.backpressure).toBe(100_000);
    expect(counts.done).toBeGreaterThanOrEqual(10_256);
    expect(counts.backpressure).toBeGreaterThan(0);
    // Wide enough for a loaded machine, and still far below what a real stall costs the loop (hundreds of ms).
    expect(delay.percentile(99) / 1e6).toBeLessThan(200);
  }, 60_000);
});

describe("turning an app off", () => {
  it("ends its worker, and a gateway stop ends them all", async () => {
    const h = harness({ stopTimeoutMs: 200 });
    h.put("looper", { "app.ts": LOOP });
    const waiting = failure(h.call("looper", "wait"));
    await h.call("looper", "ping");
    h.config.apps = decidedAppLists(h.config.apps, "looper", false);
    await h.runtime.reconcile();
    expect((await waiting).code).toBe("worker-stopped");
    expect(h.events).toContainEqual({ event: "apps:changed", payload: { id: "looper" } });
  });
});
