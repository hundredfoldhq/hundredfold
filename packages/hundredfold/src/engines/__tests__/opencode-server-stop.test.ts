import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A stop of a session whose opencode server is in a scope of the session's: the scope's end kills the server, so it has
 * to wait for the turn the stop cut short, and nothing sent meanwhile may reach that server. The server is a real process
 * (fixtures/fake-opencode.mjs). No scope is asked for: what a start would be given is said here.
 */
const inScope = vi.hoisted(() => ({ value: true }));
vi.mock("../../work-grants/session-launch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../work-grants/session-launch.js")>()),
  startsInScope: () => inScope.value,
}));
vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { OpencodeEngine } from "../opencode.js";
import { basicAuthHeader, OpencodeServerPool, type OpencodeServer } from "../opencode-server.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { EngineRunOpts } from "../../shared/types.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-opencode.mjs");
const ID = "sess-1";

describe.skipIf(process.platform === "win32")("stopping a session whose opencode server is in its scope", { timeout: 30_000 }, () => {
  let pool: OpencodeServerPool;
  let engine: OpencodeEngine;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-oc-stop-"));
    vi.stubEnv("FAKE_OPENCODE_SERVE_LOG", path.join(dir, "serve.log"));
    inScope.value = true;
    pool = new OpencodeServerPool(new PtyLifecycleManager({ maxLivePtys: 8, enforceLocalCap: false }), { bin: () => FAKE });
    engine = new OpencodeEngine({ mode: () => "server", servers: pool });
  });
  afterEach(async () => {
    vi.useRealTimers();
    engine.killAll();
    await pool.stopAll();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const run = (prompt: string) => engine.run({ prompt, cwd: HUNDREDFOLD_HOME, sessionId: ID, bin: FAKE, model: "mock/m1" } satisfies EngineRunOpts);
  const served = (): string[] => fs.readFileSync(path.join(dir, "serve.log"), "utf8").trim().split("\n");
  const starts = (): number => served().filter((line) => line.startsWith("serve ")).length;
  const busy = async (server: OpencodeServer): Promise<boolean> => {
    const res = await fetch(`${server.apiUrl}/session/status`, { headers: { authorization: basicAuthHeader(server.password) } });
    return Object.keys((await res.json()) as object).length > 0;
  };
  /** A turn that runs until it is aborted, and the server it runs on. */
  async function hanging(): Promise<{ turn: ReturnType<typeof run>; server: OpencodeServer }> {
    const turn = run("HANG please");
    await vi.waitFor(async () => expect(await busy(pool.get(ID)!)).toBe(true), { timeout: 10_000 });
    return { turn, server: pool.get(ID)! };
  }

  it("lets the scope end only once the stopped turn is over, its server up until then", async () => {
    const { turn, server } = await hanging();
    engine.kill(ID, "Interrupted: operator");
    const settled = engine.retireServer(ID);
    expect(settled).not.toBeNull();
    let early = true;
    void settled!.then(() => { early = false; });
    await vi.waitFor(async () => expect(await busy(server)).toBe(false));
    // Quiet is not over yet: the turn is still making sure that nothing starts again.
    expect([early, engine.isAlive(ID)]).toEqual([true, true]);

    await settled;

    expect([engine.isAlive(ID), server.exited]).toEqual([false, false]);
    expect((await turn).error).toBe("Interrupted: operator");
    // Whatever the host says of the scope, that server goes.
    await vi.waitFor(() => expect(server.exited).toBe(true), { timeout: 10_000 });
    expect(pool.get(ID)).toBeUndefined();
  });

  it("starts a message sent meanwhile on a server of its own, once the old one is gone", async () => {
    vi.stubEnv("FAKE_OPENCODE_EXIT_MS", "700");
    const { turn, server } = await hanging();
    engine.kill(ID, "Interrupted: operator");
    void engine.retireServer(ID);
    await turn;
    expect(server.exited).toBe(false);

    const next = await run("carry on");

    expect(next.error).toBeUndefined();
    expect(pool.get(ID)).not.toBe(server);
    expect(served()).toEqual([`serve ${server.proc.pid}`, `ended ${server.proc.pid}`, `serve ${pool.get(ID)!.proc.pid}`]);
  });

  it("takes an idle server out of use at once, and one still starting", async () => {
    await run("build it");
    const idle = pool.get(ID)!;
    await engine.retireServer(ID);
    expect((await run("again")).error).toBeUndefined();
    expect(idle.exited).toBe(true);
    await pool.stop(ID);

    vi.stubEnv("FAKE_OPENCODE_BOOTSTRAP_MS", "3000");
    const turn = run("build it");
    await vi.waitFor(() => expect(starts()).toBe(3), { timeout: 10_000 });
    engine.kill(ID, "Interrupted: operator");
    await engine.retireServer(ID);
    expect((await turn).error).toBe("Interrupted: operator");
    vi.stubEnv("FAKE_OPENCODE_BOOTSTRAP_MS", "0");
    expect((await run("once more")).error).toBeUndefined();
    expect(starts()).toBe(4);
  });

  it("gives a message typed in the terminal no server that is going", async () => {
    const { turn } = await hanging();
    engine.kill(ID, "Interrupted: operator");
    const settled = engine.retireServer(ID);
    await expect(pool.promptAsync(ID, "ses_1", "typed")).rejects.toThrow(/was stopped/);
    await expect(pool.readBackBeforeMessage(ID)).rejects.toThrow(/was stopped/);
    await settled;
    await turn;
  });

  it("waits twenty seconds at most, and then starts another all the same", async () => {
    await run("build it");
    const server = pool.get(ID)!;
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    let ended = false;
    void pool.retire(ID, new Promise(() => {}))!.then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(19_900);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(ended).toBe(true);
    while (!server.exited) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    expect((await run("carry on")).error).toBeUndefined();
    expect(pool.get(ID)).not.toBe(server);
  });

  it("leaves a server that is in no scope as it was: it outlives the stop and takes the next message", async () => {
    inScope.value = false;
    const { turn, server } = await hanging();
    engine.kill(ID, "Interrupted: operator");
    expect(engine.retireServer(ID)).toBeNull();
    await turn;
    expect((await run("carry on")).error).toBeUndefined();
    expect(pool.get(ID)).toBe(server);
    expect(starts()).toBe(1);
  });
});
