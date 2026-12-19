import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

/**
 * Live test of steering a running turn against a REAL Claude Code.
 *
 * Skipped unless CLAUDE_STEER_LIVE=1: it spends model tokens, needs a signed-in
 * `claude`, and takes about a minute. It is the check the fake-PTY suite cannot
 * make — that the real TUI queues a message pasted into a busy turn, folds it
 * in at the next tool boundary, and records that in the transcript the engine
 * reads. Run with:
 *
 *   CLAUDE_STEER_LIVE=1 CLAUDE_BIN=~/.local/bin/claude \
 *   CLAUDE_STEER_CONFIG_DIR=<the signed-in Claude config directory, e.g. ~/.claude> \
 *   CLAUDE_STEER_CWD=<a directory Claude Code already trusts> \
 *   [CLAUDE_STEER_MODEL=haiku] [CLAUDE_STEER_REMOTE=localhost] \
 *   pnpm exec vitest run src/engines/__tests__/claude-interactive-steer-live.test.ts
 *
 * The hooks reach a real HookRegistry through a small HTTP relay, as they reach
 * the gateway's in production. The suite replaces CLAUDE_CONFIG_DIR so no test
 * reaches real credentials; this one names the account on purpose.
 *
 * With CLAUDE_STEER_REMOTE the same turns run as those of a session on another
 * host: claude behind a real `ssh -tt` to that name, its transcript followed over
 * a second ssh. The name has to lead back to this machine with key-only login;
 * only what staging a real host would write there is stood in for.
 */
const LIVE = process.env.CLAUDE_STEER_LIVE === "1";
const BIN = process.env.CLAUDE_BIN ?? "claude";
const CWD = process.env.CLAUDE_STEER_CWD ?? process.cwd();
const MODEL = process.env.CLAUDE_STEER_MODEL ?? "haiku";
const CONFIG_DIR = process.env.CLAUDE_STEER_CONFIG_DIR;

const REMOTE = process.env.CLAUDE_STEER_REMOTE;

const hoisted = vi.hoisted(() => ({ settingsPath: "", envFilePath: "", tunnelPort: 0 }));
vi.mock("../remote-stage.js", async (importOriginal) => {
  const facts = { home: "/", stageDir: "/", nodeBin: process.execPath, claudeBin: process.env.CLAUDE_BIN, hundredfoldVersion: "0", entryDir: "/" };
  return {
    ...(await importOriginal<typeof import("../remote-stage.js")>()),
    ensureRemoteReady: async () => ({ ready: true, facts }),
    cachedRemoteFacts: () => facts,
    gatherFacts: async () => facts,
    prepareRemoteSession: async () => ({ destination: process.env.CLAUDE_STEER_REMOTE, tunnelPort: hoisted.tunnelPort, sessionHome: "/nonexistent", settingsPath: hoisted.settingsPath, envFilePath: hoisted.envFilePath }),
  };
});
vi.mock("../../shared/claude-settings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/claude-settings.js")>()),
  writeSessionSettings: () => hoisted.settingsPath,
}));

import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HookRegistry } from "../../gateway/hook-registry.js";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import { isolateLiveClaudeEnv } from "./live-claude-env.js";

const STEER = "STEER-MSG: also add the single word PINEAPPLE to your final answer.";
const SLEEP = 'node -e "setTimeout(()=>{},20000)"';

const dirs: string[] = [];
// The real claude gets its own HOME and no auto-updater (see live-claude-env.ts), and the host's launcher link is checked after.
let liveEnv: ReturnType<typeof isolateLiveClaudeEnv> | undefined;
beforeAll(() => { if (LIVE) liveEnv = isolateLiveClaudeEnv(); });
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  liveEnv?.restore();
});

/** One engine on a real claude, with its hooks relayed into a real HookRegistry. */
async function liveEngine(id: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-steer-live-"));
  dirs.push(dir);
  const registry = new HookRegistry(30_000, 5_000, 2_000);
  const hooks: Array<{ event: string; prompt?: string; last?: string }> = [];
  const unclaimed: string[] = [];
  registry.setUnclaimedHookHandler((_id, h) => { unclaimed.push(String(h.last_assistant_message ?? "")); });
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      try {
        const h = JSON.parse(body);
        hooks.push({ event: h.hook_event_name, prompt: h.prompt, last: h.last_assistant_message });
        registry.deliver(id, h);
      } catch { /* not a hook */ }
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const relay = path.join(dir, "relay.mjs");
  fs.writeFileSync(relay, [
    'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d);',
    `process.stdin.on("end",()=>fetch("http://127.0.0.1:${port}/",{method:"POST",body:s}).catch(()=>{}).finally(()=>process.exit(0)));`,
  ].join(""));
  const cmd = { type: "command", command: `node ${relay}` };
  hoisted.settingsPath = path.join(dir, "settings.json");
  fs.writeFileSync(hoisted.settingsPath, JSON.stringify({
    hooks: Object.fromEntries(["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "PreToolUse", "PostToolUse", "Notification", "PostCompact"].map((e) => [e, [{ hooks: [cmd] }]])),
  }));
  hoisted.envFilePath = path.join(dir, "env.sh");
  fs.writeFileSync(hoisted.envFilePath, ["HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "DISABLE_AUTOUPDATER", "DISABLE_INSTALLATION_CHECKS"]
    .map((name) => `export ${name}='${process.env[name]}'\n`).join(""));
  hoisted.tunnelPort = 42_000 + Math.floor(Math.random() * 2_000);
  const lifecycle = new PtyLifecycleManager({ maxLivePtys: 4 });
  const engine = new InteractiveClaudeEngine(lifecycle, registry, { gatewayPort: () => port, remote: () => ({ root: CWD, mount: "/nonexistent" }) as never });
  const target = REMOTE ? { remoteHost: REMOTE, remoteCwd: CWD, remoteClaudeConfigDir: CONFIG_DIR } : {};
  const runOpts = (prompt: string) => ({ sessionId: id, prompt, cwd: CWD, bin: BIN, model: MODEL, claudeProfile: claudeProfileFromDir(CONFIG_DIR!), ...target }) as any;
  const until = async (done: () => boolean, ms: number) => {
    const deadline = Date.now() + ms;
    while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
    return done();
  };
  return {
    engine, lifecycle, hooks, unclaimed, runOpts, until,
    close() { engine.killAll(); registry.dispose?.(); server.close(); },
  };
}

describe.skipIf(!LIVE || !CONFIG_DIR)("InteractiveClaudeEngine steering — real Claude Code", () => {
  it("an input handed to a running turn is answered within it: no kill, one turn", async () => {
    const id = "steer-live-fold";
    const live = await liveEngine(id);
    const { engine, lifecycle, hooks, unclaimed, until } = live;
    try {
      const turn = engine.run(live.runOpts(`Run exactly this Bash command in the foreground, never in the background: ${SLEEP}  Then run it a second time, also in the foreground, in a separate Bash call. Then reply with exactly: FIRST-DONE`));
      // Not steerable until the turn's own prompt is running.
      expect(engine.canSteer(id)).toBe(false);
      expect(await until(() => engine.canSteer(id), 60_000)).toBe(true);
      // Into the first tool call, so the turn is demonstrably mid-work.
      expect(await until(() => hooks.some((h) => h.event === "PreToolUse"), 60_000)).toBe(true);
      const ptyBefore = lifecycle.getWarm(id);
      expect(ptyBefore).toBeDefined();

      const steeredAt = Date.now();
      expect(await engine.steer(id, STEER)).toBe("steered");
      // Taken in at the tool boundary, while the turn is still running.
      expect(engine.isTurnRunning(id)).toBe(true);
      expect(Date.now() - steeredAt).toBeLessThan(45_000);

      const result = await turn;
      expect(result.error).toBeUndefined();
      // The model read it in the same turn: its one answer carries both.
      expect(result.result).toContain("FIRST-DONE");
      expect(result.result).toContain("PINEAPPLE");
      // Not cut off: the same process served the whole turn, and is still up.
      expect(lifecycle.getWarm(id)).toBe(ptyBefore);
      // One turn: one Stop, and nothing left over for the external-turn sync.
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 3_000));
      expect(unclaimed).toEqual([]);
      expect(engine.holdsTurn(id)).toBe(false);
    } finally {
      live.close();
    }
  }, 240_000);

  it("a multi-line input (recorded wrapped in pasted_content tags) is taken in and answered once", async () => {
    const id = "steer-live-multiline";
    const live = await liveEngine(id);
    const { engine, hooks, unclaimed, until } = live;
    try {
      const turn = engine.run(live.runOpts(`Run exactly this Bash command in the foreground, never in the background: ${SLEEP}  Then run it a second time, also in the foreground, in a separate Bash call. Then reply with exactly: FIRST-DONE`));
      expect(await until(() => engine.canSteer(id), 60_000)).toBe(true);
      expect(await until(() => hooks.some((h) => h.event === "PreToolUse"), 60_000)).toBe(true);
      const outcome = await engine.steer(id, "/notacommand STEER-C: also add the word PAPAYA\n  `inline code`\n```js\nconst x = 1;\n```\n@file !bang trailing   ");
      // Taken in at the boundary, not "withdrawn" after the turn: it was answered.
      expect(outcome).toBe("steered");
      expect(engine.isTurnRunning(id)).toBe(true);
      const result = await turn;
      expect(result.result).toContain("PAPAYA");
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 3_000));
      expect(unclaimed).toEqual([]);
      expect(engine.holdsTurn(id)).toBe(false);
    } finally {
      live.close();
    }
  }, 240_000);

  it("two inputs handed over at once are both taken in and answered once", async () => {
    const id = "steer-live-concurrent";
    const live = await liveEngine(id);
    const { engine, hooks, unclaimed, until } = live;
    try {
      const turn = engine.run(live.runOpts(`Run exactly this Bash command in the foreground, never in the background: ${SLEEP}  Then run it a second time, also in the foreground, in a separate Bash call. Then reply with exactly: FIRST-DONE`));
      expect(await until(() => engine.canSteer(id), 60_000)).toBe(true);
      expect(await until(() => hooks.some((h) => h.event === "PreToolUse"), 60_000)).toBe(true);
      // Claude Code may merge the two into one message; either way each was delivered.
      const outcomes = await Promise.all([
        engine.steer(id, "STEER-A: also add the word MANGO to your final answer."),
        engine.steer(id, "STEER-B: also add the word KIWI to your final answer."),
      ]);
      expect(outcomes).toEqual(["steered", "steered"]);
      const result = await turn;
      expect(result.result).toContain("MANGO");
      expect(result.result).toContain("KIWI");
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 3_000));
      expect(unclaimed).toEqual([]);
      expect(engine.holdsTurn(id)).toBe(false);
    } finally {
      live.close();
    }
  }, 240_000);

  it("a turn that ends before a tool boundary: the input runs as the next turn, and the session is held for it", async () => {
    const id = "steer-live-unfolded";
    const live = await liveEngine(id);
    const { engine, lifecycle, hooks, unclaimed, until } = live;
    try {
      // No tools: the turn never reaches a boundary to fold the input at.
      const turn = engine.run(live.runOpts("Write a 400-word essay about the history of lighthouses. Use no tools. Start immediately."));
      expect(await until(() => engine.canSteer(id), 60_000)).toBe(true);
      const ptyBefore = lifecycle.getWarm(id);

      let outcome: string | undefined;
      void engine.steer(id, "Reply with the single word PINEAPPLE.").then((o) => { outcome = o; });
      const result = await turn;
      expect(result.error).toBeUndefined();
      // The turn's own answer is the essay, not the steered input's.
      expect(result.result).not.toContain("PINEAPPLE");
      // Claude Code dequeues the input after the Stop; it cannot be taken back.
      expect(await until(() => outcome !== undefined, 10_000)).toBe(true);
      expect(outcome).toBe("next-turn");
      expect(lifecycle.getWarm(id)).toBe(ptyBefore);
      // It runs as a turn of its own, which the engine holds the session for
      // and whose answer reaches the external-turn sync.
      expect(engine.holdsTurn(id) || unclaimed.length > 0).toBe(true);
      expect(await until(() => unclaimed.length > 0, 60_000)).toBe(true);
      expect(unclaimed[0]).toContain("PINEAPPLE");
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(2);
    } finally {
      live.close();
    }
  }, 240_000);

  // A session on another host is not cut.
  it.skipIf(REMOTE !== undefined).each(["at a tool boundary", "while it is only writing"] as const)("a turn cut %s with an input still queued: the input is not lost", async (when) => {
    const tools = when === "at a tool boundary";
    const id = tools ? "steer-live-cut-tool" : "steer-live-cut-text";
    const live = await liveEngine(id);
    const { engine, hooks, until } = live;
    try {
      const turn = engine.run(live.runOpts(tools
        ? `Run exactly this Bash command in the foreground, never in the background: ${SLEEP}  Then run it a second time, also in the foreground, in a separate Bash call. Then reply with exactly: FIRST-DONE`
        : "Write a 1500-word essay about the history of lighthouses. Use no tools. Start immediately."));
      expect(await until(() => engine.canSteer(id), 60_000)).toBe(true);
      if (tools) expect(await until(() => hooks.some((h) => h.event === "PreToolUse"), 60_000)).toBe(true);
      const submits = () => hooks.filter((h) => h.event === "UserPromptSubmit").length;
      const before = submits();
      let outcome: string | undefined;
      void engine.steer(id, "The code word is PINEAPPLE.").then((o) => { outcome = o; });
      expect(await until(() => submits() > before, 15_000)).toBe(true);
      const cut = await engine.interruptAtToolBoundary(id, "Interrupted: new message", { waitMs: 60_000 });
      expect(cut).toBe("interrupted");
      const result = await turn;
      expect(await until(() => outcome !== undefined, 10_000)).toBe(true);
      // Folded in at that boundary, or run by Claude Code after the Esc: never put back in the composer.
      expect(outcome).not.toBe("withdrawn");
      const next = await engine.run({ ...live.runOpts("Which code word were you given? Reply with that word only, or NONE. Use no tools."), resumeSessionId: result.sessionId });
      expect(next.result).toContain("PINEAPPLE");
      expect(submits()).toBe(before + 2);
    } finally {
      live.close();
    }
  }, 240_000);
});
