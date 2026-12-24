import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appsDir, install, startGateway, TOKEN, writeConfig } from "../../gateway/__tests__/apps-api-harness.js";

/** `hundredfold app ...` against a running gateway (contract §8). */

const APP = `
import type { AppServerContext } from "@hundredfold/app"
export const skill = "Count shelves.\\nAsk which one."
export const server = {
  /** Add a step. */
  async addStep(input: { title: string; minutes: number; oven?: boolean }, ctx: AppServerContext) { return { input, caller: ctx.caller } },
  async boom() { throw new Error("shelf\\nis empty") },
  async remind({ note }: { note: string }, ctx: AppServerContext) { await ctx.timers.at(Date.parse("2999-01-01T00:00:00Z"), "addStep", { note }, { key: "restock" }) },
}
`;

let gateway: Awaited<ReturnType<typeof startGateway>>;
let runApp: (typeof import("../app.js"))["runApp"];

async function run(args: string[], env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runApp(args, {
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
    env: { HUNDREDFOLD_GATEWAY_URL: gateway.base, HUNDREDFOLD_GATEWAY_TOKEN: TOKEN, ...env },
    fetch,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

beforeAll(async () => {
  gateway = await startGateway();
  ({ runApp } = await import("../app.js"));
  writeConfig();
  install("shelf", { "app.ts": APP });
});

afterAll(async () => {
  await gateway.close();
});

describe("hundredfold app", () => {
  it("enables, lists and helps", async () => {
    expect(await run(["enable", "shelf"])).toEqual({ code: 0, out: "shelf enabled", err: "" });
    expect((await run(["list"])).out).toBe("shelf  ok  addStep, boom, remind");
    expect(JSON.parse((await run(["list", "--json"])).out)[0]).toMatchObject({ id: "shelf", status: "ok" });
    const help = await run(["shelf", "help"]);
    expect(help.out).toContain("Ask which one.");
    expect(help.out).toContain("addStep  Add a step.");
    expect(help.out).toContain("input: { title: string; minutes: number; oven?: boolean }");
  });

  it("calls a function with flags parsed, as the command line and the session it runs in", async () => {
    const reply = await run(["shelf", "addStep", "--title", "Rice", "--minutes", "20", "--oven"], { HUNDREDFOLD_SESSION_ID: "s-7" });
    expect(reply.code).toBe(0);
    expect(JSON.parse(reply.out)).toEqual({ input: { title: "Rice", minutes: 20, oven: true }, caller: { kind: "cli", sessionId: "s-7" } });
    const whole = await run(["shelf", "addStep", "--json", '{"title":"007","minutes":1}']);
    expect(JSON.parse(whole.out).input).toEqual({ title: "007", minutes: 1 });
  });

  it("fails on one line naming the app, the function and the reason", async () => {
    expect(await run(["shelf", "boom"])).toEqual({ code: 1, out: "", err: "shelf boom: shelf is empty" });
    expect(await run(["shelf", "nope"])).toEqual({ code: 1, out: "", err: 'shelf nope: "shelf" has no function "nope"' });
    expect(await run(["shelf", "purge"])).toMatchObject({ code: 1, err: expect.stringContaining("--yes") });
    expect((await run(["shelf", "purge", "--yes"])).out).toBe("shelf: stored data deleted; any webhook addresses it had have changed");
  });

  it("lists webhook addresses, shows their calls and rotates one", async () => {
    install("door", { "app.ts": "export const webhooks = {\n  /** The bell. */\n  async ring() {},\n}\n" });
    await run(["enable", "door"]);
    const listed = await run(["door", "webhooks"]);
    const url = new RegExp(`${gateway.base}/hooks/door/ring/[A-Za-z0-9_-]{43}`);
    expect(listed.out).toMatch(url);
    expect(listed.out).toContain("The bell.");
    const old = url.exec(listed.out)![0];
    expect((await run(["door", "webhooks", "--history", "ring"])).out).toBe("no calls yet");
    await fetch(old, { method: "POST", headers: { authorization: "Bearer x" }, body: "ding" });
    expect((await run(["door", "webhooks", "--history", "ring"])).out).toMatch(/^\S+Z  POST  204  \d+ms  \S+$/);
    const whole = JSON.parse((await run(["door", "webhooks", "--history", "ring", "--json"])).out);
    expect(whole).toMatchObject([{ status: 204, body: "ding", headers: { authorization: "[masked]" }, bodyTruncated: false }]);
    const rotated = await run(["door", "webhooks", "--rotate", "ring"]);
    expect(rotated.out).toContain("the old address no longer works");
    expect((await fetch(old, { method: "POST" })).status).toBe(404);
    expect(JSON.parse((await run(["door", "webhooks", "--json"])).out)[0].url).toBe(url.exec(rotated.out)![0]);
  });

  it("refuses a webhooks command it cannot make sense of, or about something that is not there", async () => {
    expect(await run(["door", "webhooks", "--history", "knock"])).toEqual({ code: 1, out: "", err: 'door webhooks: door has no webhook "knock"' });
    expect(await run(["ghost", "webhooks"])).toEqual({ code: 1, out: "", err: 'ghost webhooks: no app "ghost" is installed' });
    expect((await run(["door", "webhooks", "--rotate"])).err).toContain("--rotate <name>");
    expect((await run(["door", "webhooks", "--rotate", "ring", "--history", "ring"])).code).toBe(1);
  });

  it("leaves out a call that is pushed out of the history while it is being read", async () => {
    const { webhooks } = await import("../app-webhooks.js");
    const out: string[] = [];
    const request = async (_method: string, tail: string) => {
      if (tail.endsWith("/calls")) return { status: 200, body: [{ id: "kept" }, { id: "gone" }] };
      return tail.endsWith("/kept") ? { status: 200, body: { id: "kept" } } : { status: 404, body: { error: "Not found" } };
    };
    await webhooks({ id: "door", args: ["--history", "ring", "--json"], out: (text) => void out.push(text), request });
    expect(JSON.parse(out[0]!)).toEqual([{ id: "kept" }]);
  });

  it("lists the timers still to fire, of an app that is off too", async () => {
    expect((await run(["shelf", "timers"])).out).toBe("no timers waiting");
    await run(["shelf", "remind", "--note", "rice"]);
    // A side session's result waiting for its callback is no timer: neither the route nor the command line shows it.
    const { insertCallback } = await import("../../apps/timer-store.js");
    insertCallback("shelf", { fn: "addStep", sessionId: "s-waiting", result: {} }, Date.now());
    const line = '2999-01-01T00:00:00.000Z  restock  addStep  {"note":"rice"}';
    expect((await run(["shelf", "timers"])).out).toBe(line);
    await run(["disable", "shelf"]);
    expect((await run(["shelf", "timers"])).out).toBe(line);
    expect(JSON.parse((await run(["shelf", "timers", "--json"])).out)).toMatchObject([{ key: "restock", fn: "addStep", payload: { note: "rice" }, origin: { kind: "cli" } }]);
    expect(await run(["ghost", "timers"])).toMatchObject({ code: 1, err: 'ghost timers: no app "ghost" is installed' });
    await run(["enable", "shelf"]);
  });

  it("says the same of a disabled app and an unknown one", async () => {
    await run(["disable", "shelf"]);
    for (const word of ["help", "addStep"]) {
      const [disabled, unknown] = [await run(["shelf", word]), await run(["ghost", word])];
      expect([disabled.code, unknown.code]).toEqual([1, 1]);
      expect(disabled.err.replaceAll("shelf", "x")).toBe(unknown.err.replaceAll("ghost", "x"));
    }
  });

  it("checks a folder without a gateway", async () => {
    const reply = await run(["check", `${appsDir}/shelf`], { HUNDREDFOLD_GATEWAY_URL: "http://127.0.0.1:1" });
    expect(reply.code).toBe(0);
    expect(reply.out).toContain("exports: server(3), skill");
  });
});
