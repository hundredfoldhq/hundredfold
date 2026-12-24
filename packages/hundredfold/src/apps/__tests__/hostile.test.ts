import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppCallFailure } from "../call-failure.js";
import { runtimeHarness } from "./runtime-harness.js";

/** What an app's own code does to its worker, on purpose or not, stays in that worker. */

type Harness = ReturnType<typeof runtimeHarness>;
const made: Harness[] = [];

function harness(): Harness {
  const one = runtimeHarness();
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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const HOSTILE = {
  "port.server.ts": `
    import { parentPort } from "node:worker_threads"
    export const post = (message) => parentPort.postMessage(message)
  `,
  "app.ts": `
    import { post } from "./port.server"
    const pause = () => new Promise((resolve) => setTimeout(resolve, 2_000))
    const throwLater = (thrown) => { setTimeout(() => { throw thrown }, 10); return pause() }
    export const server = {
      async ping() { return "pong" },
      async nothing() { await throwLater(null) },
      async missing() { await throwLater(undefined) },
      async text() { await throwLater("shelf fell") },
      async odd() { throw { toString: 1 } },
      async coded() { throw Object.assign(new Error("the oven was slow"), { code: "timeout" }) },
      async junk() {
        for (const message of [null, undefined, 1, "ready", {}, { type: "nonsense" }, { type: "result" }, { type: "request", reqId: 1, op: 5, args: null }]) post(message)
        return "sent"
      },
      async forged() { post({ type: "load-error", message: { toString: 1 } }); await pause() },
    }
  `,
};

describe("an app that throws or posts anything", () => {
  it("ends its own worker with the thrown value in the reason", async () => {
    const h = harness();
    h.put("hostile", HOSTILE);
    for (const [fn, reason] of [["nothing", "it threw null"], ["missing", "it threw undefined"], ["text", "shelf fell"], ["forged", "it does not load"]]) {
      const failed = await failure(h.call("hostile", fn!));
      expect([fn, failed.code, failed.message]).toEqual([fn, "worker-stopped", expect.stringContaining(reason!)]);
    }
    await expect(h.call("hostile", "ping")).resolves.toBe("pong");
  });

  it("has messages that are not the worker's own ignored", async () => {
    const h = harness();
    h.put("hostile", HOSTILE);
    await expect(h.call("hostile", "junk")).resolves.toBe("sent");
    await expect(h.call("hostile", "ping")).resolves.toBe("pong");
  });

  it("only fails, whatever its error looks like", async () => {
    const h = harness();
    h.put("hostile", HOSTILE);
    expect((await failure(h.call("hostile", "odd"))).code).toBe("failed");
    expect(await failure(h.call("hostile", "coded"))).toMatchObject({ code: "failed", message: "the oven was slow" });
  });
});

const DEFINES = `
import React, { Component, createContext, createElement, createRef, forwardRef, lazy, memo } from "react"
import * as Namespace from "react"
import { React as Shared, cn } from "@hundredfold/app"

const Row = memo(function Row() { return <li /> })
const Theme = createContext(null)
Theme.displayName = "Theme"
const Field = forwardRef((_props, ref) => <input ref={ref} />)
const Later = lazy(async () => ({ default: Row }))
const Again = React.memo(Row)
const Mood = Namespace.createContext("calm")
const Named = Shared.forwardRef(() => null)
const ready = createElement(Row)
const spot = createRef()
const classes = cn("row", false, "wide")
class Boundary extends React.Component { render() { return null } }
class Other extends Component { render() { return null } }

export const server = { async classes() { return classes } }
export default function Page() {
  return <Theme.Provider value={spot}><Mood.Provider value="x"><Again /><Field /><Later /><Named />{ready}<Boundary /><Other /></Mood.Provider></Theme.Provider>
}
`;

describe("React at the top of the entry", () => {
  it("leaves the server functions running", async () => {
    const h = harness();
    h.put("defines", { "app.tsx": DEFINES });
    await expect(h.call("defines", "classes")).resolves.toBe("row wide");
  });
});

const KEEPER = {
  "files.server.ts": `
    import fs from "node:fs"
    import path from "node:path"
    export const keep = (dir) => fs.writeFileSync(path.join(dir, "note"), "x")
  `,
  "app.ts": `
    import { keep } from "./files.server"
    export const server = {
      async slow() { await new Promise((resolve) => setTimeout(resolve, 1_500)) },
      async write(_input, ctx) { keep(ctx.app.dataDir) },
      async crash() { setTimeout(() => { throw new Error("gone") }, 1); await new Promise((resolve) => setTimeout(resolve, 2_000)) },
    }
  `,
};

describe("shutting down", () => {
  it("gives running calls 2 s in total, inside the 5 s after which the gateway forces its exit", async () => {
    const h = harness();
    h.put("keeper", { "app.ts": LINGER });
    h.put("other", { "app.ts": LINGER });
    const running = ["keeper", "other"].map((id) => failure(h.call(id, "linger")));
    await pause(800);
    const from = Date.now();
    await h.runtime.stop();
    const took = Date.now() - from;
    expect([took >= 1_900, took < 3_500]).toEqual([true, true]);
    for (const call of running) expect((await call).code).toBe("worker-stopped");
  });
});

const LINGER = `export const server = { async linger() { await new Promise((resolve) => setTimeout(resolve, 20_000)) } }`;

describe("deleting an app's data", () => {
  it("leaves a call made meanwhile with a data folder, and later ones too", async () => {
    const h = harness();
    h.put("keeper", KEEPER);
    await h.call("keeper", "write");
    const running = h.call("keeper", "slow");
    await pause(300);
    const deletion = h.runtime.deleteData("keeper");
    const meanwhile = h.call("keeper", "write");
    await Promise.all([running, deletion, meanwhile]);
    await h.call("keeper", "write");
    expect(fs.existsSync(path.join(h.root, "data", "keeper", "note"))).toBe(true);
  });

  it("does not forgive an unstable app", async () => {
    const h = harness();
    h.put("keeper", KEEPER);
    for (let failures = 0; failures < 5; failures++) await failure(h.call("keeper", "crash"));
    expect((await failure(h.call("keeper", "write"))).code).toBe("unstable");
    await h.runtime.deleteData("keeper");
    expect((await failure(h.call("keeper", "write"))).code).toBe("unstable");
  });
});
