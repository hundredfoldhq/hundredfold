import { afterEach, describe, expect, it } from "vitest";
import { cappedValue, cutToCap, MAX_VALUE_BYTES } from "../limits.js";
import { SideSessions } from "../side-sessions.js";
import { listTimers } from "../timer-store.js";
import { timerRequests } from "../timer-requests.js";
import { sessionsOf, timersOf } from "../worker/timers-sessions.js";
import { runtimeHarness } from "./runtime-harness.js";

/** Payloads and prompts an app hands to timers and side sessions: refused past the cap, on both threads. */

const BIG = "x".repeat(MAX_VALUE_BYTES);
const made: Array<ReturnType<typeof runtimeHarness>> = [];

afterEach(async () => {
  for (const one of made.splice(0)) await one.close();
});

describe("in the worker", () => {
  const posted: unknown[] = [];
  const channel = { send: async (...message: unknown[]) => void posted.push(message) } as never;
  const caller = { kind: "http" } as const;
  const timers = timersOf(channel, caller);
  const sessions = sessionsOf(channel, caller);

  it.each<[string, () => Promise<unknown>, RegExp]>([
    ["timers.at", () => timers.at(1, "tick", BIG), /^timers\.at: the payload is capped at 256 KB; this one is \d+ KB$/],
    ["timers.after", () => timers.after(1, "tick", { BIG }), /^timers\.after: the payload is capped at 256 KB/],
    ["a session's payload", () => sessions.start({ prompt: "hi", payload: BIG }), /^sessions\.start: the payload is capped at 256 KB/],
    ["a session's prompt", () => sessions.start({ prompt: BIG }), /^sessions\.start: the prompt is capped at 256 KB/],
  ])("refuses an oversize value from %s before it is posted", async (_what, send, message) => {
    posted.length = 0;
    await expect(send()).rejects.toThrow(message);
    expect(posted).toEqual([]);
  });

  it("posts only what a side session is read for", async () => {
    posted.length = 0;
    await sessions.start({ prompt: "hi", payload: { id: "a" }, unread: BIG } as never);
    expect(JSON.stringify(posted)).not.toContain("unread");
    expect(JSON.stringify(posted)).toContain('"payload":{"id":"a"}');
  });
});

describe("on the gateway's side", () => {
  it("refuses an oversize timer payload, naming the verb, and arms nothing", () => {
    const requests = timerRequests({ clock: { now: () => 0 }, calling: new Set(), pump: () => {} } as never, () => null);
    expect(() => requests.set("caps", { at: 1, fn: "tick", payload: BIG })).toThrow("timers.at: the payload is capped at 256 KB");
    expect(() => requests.set("caps", { after: 1, fn: "tick", payload: BIG })).toThrow("timers.after: the payload is capped at 256 KB");
    expect(listTimers("caps", new Set())).toEqual([]);
  });

  it.each(["prompt", "payload"])("refuses a side session's oversize %s", async (field) => {
    const sessions = new SideSessions({ emit: () => {}, timers: {} as never, functions: () => null, nameOf: (id) => id, onWarning: () => {} });
    await expect(sessions.start("caps", { prompt: "hi", [field]: BIG }, undefined)).rejects.toThrow(`sessions.start: the ${field} is capped at 256 KB`);
  });
});

describe("through a real worker", () => {
  it("fails the call that hands a timer too much", async () => {
    const h = runtimeHarness();
    made.push(h);
    h.put("caps", { "app.ts": `export const server = { async arm(_input, ctx) { return ctx.timers.after(1000, "arm", "x".repeat(${MAX_VALUE_BYTES})) } }` });
    await h.runtime.start();
    await expect(h.call("caps", "arm")).rejects.toThrow("timers.after: the payload is capped at 256 KB");
    expect(h.runtime.listTimers("caps")).toEqual([]);
  });
});

describe("from a webhook or the background task", () => {
  const ARM = `ctx.timers.after(1000, "tick", "x".repeat(${MAX_VALUE_BYTES}))`;
  const START = `ctx.sessions.start({ prompt: "x".repeat(${MAX_VALUE_BYTES}) })`;
  const APP = `
import { shared } from "@hundredfold/app"
export const seen = shared.map("seen")
const refusals = async (ctx) => {
  const out = []
  try { await ${ARM} } catch (error) { out.push(error.message) }
  try { await ${START} } catch (error) { out.push(error.message) }
  return out
}
export const server = { async tick() {}, async seen() { return seen.get("background") ?? null } }
export const webhooks = { async big(_request, ctx) { return { body: await refusals(ctx) } } }
export const background = { async start(ctx) { await seen.set("background", await refusals(ctx)); await ctx.sleep(Infinity) } }
`;
  const BOTH = [expect.stringContaining("timers.after: the payload is capped at 256 KB"), expect.stringContaining("sessions.start: the prompt is capped at 256 KB")];

  it("holds the same caps", async () => {
    const h = runtimeHarness();
    made.push(h);
    h.put("hooked", { "app.ts": APP });
    await h.runtime.start();
    let fromTask: unknown = null;
    for (let i = 0; i < 500 && fromTask === null; i++) {
      fromTask = await h.call("hooked", "seen");
      if (fromTask === null) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(fromTask).toEqual(BOTH);
    const reply = JSON.parse(await h.runtime.webhook("hooked", "big", { method: "POST", headers: {}, query: {}, body: "" }, () => true));
    expect(JSON.parse(reply.body)).toEqual(BOTH);
    expect(h.runtime.listTimers("hooked")).toEqual([]);
  });
});

describe("the cap itself", () => {
  it("lets a value up to the cap through, as JSON would carry it", () => {
    const most = "x".repeat(MAX_VALUE_BYTES - 2);
    expect(cappedValue("timers.at", "payload", most)).toBe(most);
    expect(cappedValue("timers.at", "payload", undefined)).toBeUndefined();
    expect(() => cappedValue("timers.at", "payload", () => 1)).toThrow("timers.at: the payload must be JSON-serializable");
  });

  it.each([["plain", "a"], ["escaped", '"'], ["multi-byte", "€"], ["paired", "😀"]])("cuts a %s answer to fit, and says so", (_kind, unit) => {
    const cut = cutToCap(unit.repeat(MAX_VALUE_BYTES));
    const bytes = Buffer.byteLength(JSON.stringify(cut));
    expect(bytes).toBeLessThanOrEqual(MAX_VALUE_BYTES);
    expect(bytes).toBeGreaterThan(MAX_VALUE_BYTES - 16);
    expect(cut.endsWith("\n[cut here: an app is given at most 256 KB of an answer]")).toBe(true);
    // No half of a surrogate pair is left at the cut.
    expect(Buffer.from(cut, "utf8").toString("utf8")).toBe(cut);
  });

  it("leaves an answer that fits as it is", () => {
    expect(cutToCap("done")).toBe("done");
  });
});
