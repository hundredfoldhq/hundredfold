import { afterEach, describe, expect, it } from "vitest";
import { MAX_UNACKED } from "../protocol.js";
import { appStorage } from "../storage.js";
import type { SharedChange } from "../shared-types.js";
import { runtimeHarness, until } from "./runtime-harness.js";

/** Shared data as an app's own code sees it, in a real worker, and what the gateway does around it. */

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

const KITCHEN = `
import { shared } from "@hundredfold/app"
export const steps = shared.list("steps")
export const freezer = shared.map("freezer")
export const session = shared.value("session", { startedAt: null })
const failed = (error) => ({ name: error.name, code: error.code ?? null, message: error.message })
export const server = {
  async read() { return { steps: steps.all(), freezer: freezer.entries(), session: session.get() } },
  async later({ ms }) { await new Promise((resolve) => setTimeout(resolve, ms)); return steps.all().map((step) => step.title) },
  async cook() {
    const rice = await steps.push({ title: "Rice", status: "waiting" })
    const soup = await steps.push({ title: "Soup", status: "waiting" })
    const seen = steps.all().map((step) => step.title)
    const updated = await steps.update(rice.id, { status: "done" })
    await steps.move(soup.id, 0)
    await freezer.set("curry", { portions: 2 })
    await freezer.set("stew", { portions: 1 })
    await freezer.delete("stew")
    const set = await session.set({ startedAt: 1 })
    const after = steps.all().map((step) => step.title + ":" + step.status)
    await steps.remove(soup.id)
    const got = [steps.get(rice.id).status, steps.get(soup.id) ?? null, freezer.get("curry").portions, session.get().startedAt]
    await steps.clear()
    return { seen, updated: updated.status, after, got, set, left: steps.all() }
  },
  async change() {
    const [step] = steps.all()
    const attempts = []
    for (const attempt of [() => { step.title = "x" }, () => { freezer.get("curry").portions += 1 }, () => { session.get().startedAt = 2 }]) {
      try { attempt(); attempts.push("changed") } catch (error) { attempts.push(error.name) }
    }
    const list = steps.all()
    list.length = 0
    return { attempts, left: steps.all().length }
  },
  async refused() {
    // A function cannot be copied to another thread, so only a refusal made before posting can name the cap.
    const huge = { text: "x".repeat(300 * 1024), method() {} }
    return {
      push: await steps.push(huge).catch(failed),
      set: await session.set(huge).catch(failed),
      entry: await freezer.set("k", huge).catch(failed),
      update: await steps.update("nosuchid", {}).catch(failed),
    }
  },
  async store({ size }, ctx) {
    const value = { text: "x".repeat(size), method() {} }
    return ctx.storage.set("big", value).then(() => "stored", failed)
  },
  async fits({ size }, ctx) { await ctx.storage.set("fits", "x".repeat(size)); return (await ctx.storage.get("fits")).length },
  async asJson(_input, ctx) {
    // Neither can be copied to another thread as it is; both have a JSON form, which is what a page would send.
    class Money { n = 5; method = () => 1; toJSON() { return "money:" + this.n } }
    const values = { money: new Money(), url: new URL("http://example.com/a"), map: new Map([["k", "x".repeat(400 * 1024)]]) }
    const kept = {}
    for (const [name, value] of Object.entries(values)) {
      await ctx.storage.set(name, value)
      await freezer.set(name, value)
      kept[name] = [await ctx.storage.get(name), freezer.get(name)]
    }
    return kept
  },
}
`;

async function kitchen(id: string, options?: Parameters<typeof runtimeHarness>[0]) {
  const h = harness(options);
  h.put(id, { "app.ts": KITCHEN });
  await h.runtime.start();
  return { h, store: await h.runtime.sharedFor(id) };
}

describe("an app's shared data in its worker", () => {
  it("reads and writes every kind, each write seen by the next read", async () => {
    const { h, store } = await kitchen("kitchen-every");
    const changes: SharedChange[] = [];
    store.subscribe("kitchen-every", { change: (change) => void changes.push(change), reset: () => {} });
    await expect(h.call("kitchen-every", "cook")).resolves.toEqual({
      seen: ["Rice", "Soup"],
      updated: "done",
      after: ["Soup:waiting", "Rice:done"],
      got: ["done", null, 2, 1],
      set: { startedAt: 1 },
      left: [],
    });
    expect(changes.map((change) => `${change.version} ${change.key} ${change.op}`)).toEqual([
      "1 steps push", "2 steps push", "3 steps update", "4 steps move", "5 freezer mapSet", "6 freezer mapSet", "7 freezer mapDelete", "8 session set", "9 steps remove", "10 steps clear",
    ]);
  });

  it("sees a page's write before its next call returns, and during a call that is running", async () => {
    const { h, store } = await kitchen("kitchen-page");
    await expect(h.call("kitchen-page", "read")).resolves.toEqual({ steps: [], freezer: [], session: { startedAt: null } });
    store.apply("kitchen-page", "steps", { op: "push", item: { title: "from the page" } });
    await expect(h.call("kitchen-page", "read")).resolves.toMatchObject({ steps: [{ title: "from the page" }] });
    const running = h.call("kitchen-page", "later", { ms: 300 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    store.apply("kitchen-page", "steps", { op: "push", item: { title: "while it ran" } });
    await expect(running).resolves.toEqual(["from the page", "while it ran"]);
  });

  it("hands out what cannot be changed behind the gateway's back", async () => {
    const { h, store } = await kitchen("kitchen-frozen");
    store.apply("kitchen-frozen", "steps", { op: "push", item: { title: "a" } });
    store.apply("kitchen-frozen", "freezer", { op: "mapSet", mapKey: "curry", value: { portions: 1 } });
    await expect(h.call("kitchen-frozen", "change")).resolves.toEqual({ attempts: ["TypeError", "TypeError", "TypeError"], left: 1 });
  });

  it("refuses an oversize write before posting it", async () => {
    const { h } = await kitchen("kitchen-caps");
    const capped = { name: "RangeError", code: null, message: expect.stringContaining("capped at 256 KB") };
    await expect(h.call("kitchen-caps", "refused")).resolves.toEqual({
      push: capped,
      set: capped,
      entry: capped,
      update: { name: "SharedError", code: "no-item", message: '"steps" has no item "nosuchid"' },
    });
  });

  it("posts the JSON it measured, so a value is stored as a page's would be", async () => {
    const { h } = await kitchen("kitchen-json");
    await expect(h.call("kitchen-json", "asJson")).resolves.toEqual({
      money: ["money:5", "money:5"],
      url: ["http://example.com/a", "http://example.com/a"],
      // A Map's JSON is empty, however much it holds: none of it crosses to the gateway.
      map: [{}, {}],
    });
  });

  it("caps each storage value at 256 KB, in the worker and again in the gateway", async () => {
    const { h } = await kitchen("kitchen-storage");
    await expect(h.call("kitchen-storage", "store", { size: 300 * 1024 })).resolves.toMatchObject({ name: "RangeError", message: expect.stringContaining('capped at 256 KB; set("big")') });
    await expect(h.call("kitchen-storage", "fits", { size: 256 * 1024 - 2 })).resolves.toBe(256 * 1024 - 2);
    expect(() => appStorage("kitchen-storage").set("direct", "x".repeat(256 * 1024))).toThrow(/capped at 256 KB/);
    expect(appStorage("kitchen-storage").get("direct")).toBeUndefined();
  });

  it("keeps its data through a restart and an edit", async () => {
    const first = await kitchen("kitchen-restart");
    first.store.apply("kitchen-restart", "steps", { op: "push", item: { title: "kept" } });
    await first.h.runtime.stop();
    const { h } = await kitchen("kitchen-restart");
    await expect(h.call("kitchen-restart", "read")).resolves.toMatchObject({ steps: [{ title: "kept" }] });
    h.put("kitchen-restart", { "app.ts": KITCHEN.replace("async read()", "async count() { return steps.all().length },\n  async read()") });
    await expect(h.call("kitchen-restart", "count")).resolves.toBe(1);
  });

  it("is cleared by a purge, which whoever listens is told of", async () => {
    const { h, store } = await kitchen("kitchen-purge");
    await h.call("kitchen-purge", "cook");
    store.apply("kitchen-purge", "steps", { op: "push", item: { title: "a" } });
    let resets = 0;
    store.subscribe("kitchen-purge", { change: () => {}, reset: () => resets++ });
    await h.runtime.deleteData("kitchen-purge");
    expect(resets).toBe(1);
    await expect(h.call("kitchen-purge", "read")).resolves.toEqual({ steps: [], freezer: [], session: { startedAt: null } });
    expect((await h.runtime.sharedFor("kitchen-purge")).snapshot("kitchen-purge").version).toBe(0);
  });

  it("does not load while a key is stored as another kind than its code declares", async () => {
    const { h, store } = await kitchen("kitchen-kind");
    store.apply("kitchen-kind", "steps", { op: "push", item: { title: "a" } });
    h.put("kitchen-kind", { "app.ts": KITCHEN.replace('shared.list("steps")', 'shared.map("steps")') });
    const [row] = await h.runtime.list();
    expect(row).toMatchObject({ status: "error", error: expect.stringContaining('shared data "steps" is stored as a list') });
    await expect(h.call("kitchen-kind", "read")).rejects.toMatchObject({ code: "load-error" });
    await expect(h.runtime.sharedFor("kitchen-kind")).rejects.toMatchObject({ code: "load-error" });
    h.put("kitchen-kind", { "app.ts": KITCHEN });
    await expect(h.call("kitchen-kind", "read")).resolves.toMatchObject({ steps: [{ title: "a" }] });
  });

  it("is let go when the app is turned off, and takes no more reads", async () => {
    const { h, store } = await kitchen("kitchen-off");
    let resets = 0;
    store.subscribe("kitchen-off", { change: () => {}, reset: () => resets++ });
    h.config.apps = { enabled: [] };
    await h.runtime.reconcile();
    expect(resets).toBe(1);
    await expect(h.runtime.sharedFor("kitchen-off")).rejects.toMatchObject({ code: "not-found" });
  });
});

const COPIES = `
import { cloneElement } from "react"
import { React } from "@hundredfold/app"
const base = <div className="a" />
const one = cloneElement(base, { id: "b" })
const two = React.cloneElement(base, { id: "c" })
export const server = { async props() { return [one.props, two.props, base.props] } }
export default function Page() { return one }
`;

describe("a top-level cloneElement", () => {
  it("does not stop the gateway half loading", async () => {
    const h = harness();
    h.put("copies", { "app.tsx": COPIES });
    await expect(h.call("copies", "props")).resolves.toEqual([{ className: "a", id: "b" }, { className: "a", id: "c" }, { className: "a" }]);
  });
});

const FLOOD = `
import { shared } from "@hundredfold/app"
export const steps = shared.list("steps")
export const server = {
  /** \`burst\` writes are sent without awaiting any of them, then all are waited for. */
  async flood({ count, burst }) {
    const ids = steps.all().map((step) => step.id)
    const outcomes = { applied: 0, backpressure: 0 }
    for (let sent = 0; sent < count; ) {
      const writes = []
      for (let i = 0; i < burst && sent < count; i++, sent++) {
        writes.push(steps.update(ids[sent % ids.length], { n: sent }).then(() => void outcomes.applied++, (error) => void outcomes[error.code]++))
      }
      await Promise.all(writes)
    }
    return outcomes
  },
  async last({ count }) { return steps.all()[(count - 1) % steps.all().length].n },
}
`;

describe("a flood of writes", () => {
  it("of 100,000 updates to a 30,000-item list leaves another app answering and each loop turn to less than one worker's in-flight window", async () => {
    const h = harness({ callTimeoutMs: 120_000 });
    h.put("flood", { "app.ts": FLOOD });
    h.put("quiet", { "app.ts": "export const server = { async echo(input) { return input } }" });
    await h.runtime.start();
    const store = await h.runtime.sharedFor("flood");
    for (let i = 0; i < 30_000; i++) store.apply("flood", "steps", { op: "push", item: { n: -1 } });
    // A socket's worth of work for every change, and how many writes the gateway applies in one event loop turn.
    let sent = 0;
    let sinceTurn = 0;
    store.subscribe("flood", { change: (_change, json) => { sent += json().length; sinceTurn++; }, reset: () => {} });
    // Both workers up, and the flood's copy built, before the clock starts.
    await h.call("quiet", "echo", { warm: true });
    await h.call("flood", "last", { count: 1 });

    // Sampled with setImmediate, one sample per event loop turn. Wall-clock loop delay also counts the time the
    // process waits for a processor, so a busy machine failed this test while the gateway was yielding as designed;
    // the most writes one turn applies is how much the loop does in one go, which load does not change.
    let sampling = true;
    const writesPerTurn: number[] = [];
    const recordTurn = () => {
      writesPerTurn.push(sinceTurn);
      sinceTurn = 0;
    };
    const sample = () => {
      if (!sampling) return;
      recordTurn();
      setImmediate(sample);
    };
    setImmediate(sample);
    // Every write sent at once: past what may wait, they are refused in the worker.
    const atOnce = await h.call("flood", "flood", { count: 100_000, burst: 100_000 });
    expect(atOnce.applied).toBeGreaterThan(10_000);
    expect(atOnce.applied + atOnce.backpressure).toBe(100_000);

    // In bursts no larger than may wait, so the gateway applies all 100,000.
    let finished = false;
    const flooding = h.call("flood", "flood", { count: 100_000, burst: 10_000 }).finally(() => (finished = true));
    await until(() => store.snapshot("flood").version > 30_000 + atOnce.applied);
    await expect(h.call("quiet", "echo", { during: true })).resolves.toEqual({ during: true });
    expect(finished).toBe(false);
    await expect(flooding).resolves.toEqual({ applied: 100_000, backpressure: 0 });
    sampling = false;
    recordTurn();

    // The pump gives each app a few milliseconds a loop turn instead of draining the worker's whole in-flight window,
    // so one turn applies less than MAX_UNACKED writes; without that stop, a turn applies all of them.
    const busiestTurn = writesPerTurn.reduce((most, count) => Math.max(most, count), 0);
    expect(busiestTurn).toBeLessThan(MAX_UNACKED);
    expect(store.snapshot("flood").version).toBe(30_000 + atOnce.applied + 100_000);
    await expect(h.call("flood", "last", { count: 100_000 })).resolves.toBe(99_999);
    expect(sent).toBeGreaterThan(0);
    process.stdout.write(`flood: ${atOnce.applied} applied at once, then 100000; busiest loop turn ${busiestTurn} writes\n`);
  }, 180_000);
});

