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
 * With CLAUDE_STEER_REMOTE the turns that take an input between two calls run as
 * those of a session on another host: claude behind a real `ssh -tt` to that name.
 * The name has to lead back to this machine with key-only login; only what staging
 * a real host would write there is stood in for.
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
  const hooks: Array<{ event: string; prompt?: string; last?: string; movedToBackground?: boolean }> = [];
  const unclaimed: string[] = [];
  registry.setUnclaimedHookHandler((_id, h) => { unclaimed.push(String(h.last_assistant_message ?? "")); });
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", async () => {
      try {
        const h = JSON.parse(body);
        hooks.push({ event: h.hook_event_name, prompt: h.prompt, last: h.last_assistant_message, movedToBackground: typeof h.tool_response?.backgroundTaskId === "string" });
        await registry.deliver(id, h);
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
  const TWO_CALLS = `Run exactly this Bash command in the foreground, never in the background: ${SLEEP}  Then run it a second time, also in the foreground, in a separate Bash call. Then reply with exactly: FIRST-DONE, and after it any words that messages reaching you meanwhile ask you to add.`;

  // 20 s calls: an input queued while one runs would have Claude Code move it to the background after about 7 s.
  it.each([
    ["one input", [STEER], ["PINEAPPLE"]],
    ["a multi-line input with characters the TUI acts on", ["/notacommand STEER-C: also add the word PAPAYA to your final answer\n  `inline code`\n```js\nconst x = 1;\n```\n@file !bang trailing   "], ["PAPAYA"]],
    ["two inputs", ["STEER-A: also add the word MANGO to your final answer.", "STEER-B: also add the word KIWI to your final answer."], ["MANGO", "KIWI"]],
  ] as const)("between two calls, %s: read in the turn, no call cut or moved, one answer", async (_name, inputs, words) => {
    const id = `steer-live-between-${words[0].toLowerCase()}`;
    const live = await liveEngine(id);
    const { engine, lifecycle, hooks, unclaimed, until } = live;
    try {
      const turn = engine.run(live.runOpts(TWO_CALLS));
      expect(await until(() => engine.canSteer(id, { betweenCalls: true }), 60_000)).toBe(true);
      expect(await until(() => hooks.some((h) => h.event === "PreToolUse"), 60_000)).toBe(true);
      const ptyBefore = lifecycle.getWarm(id);

      expect(await Promise.all(inputs.map((input) => engine.steer(id, input, { betweenCalls: true })))).toEqual(inputs.map(() => "steered"));
      // Typed in only once the first call had ended, and before the second began.
      expect(hooks.filter((h) => h.event === "PostToolUse")).toHaveLength(1);
      expect(hooks.filter((h) => h.event === "PreToolUse")).toHaveLength(1);

      const result = await turn;
      expect(result.error).toBeUndefined();
      for (const word of ["FIRST-DONE", ...words]) expect(result.result).toContain(word);
      expect(hooks.filter((h) => h.event === "PostToolUse").map((h) => h.movedToBackground)).toEqual([false, false]);
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
      expect(lifecycle.getWarm(id)).toBe(ptyBefore);
      await new Promise((r) => setTimeout(r, 3_000));
      expect(unclaimed).toEqual([]);
      expect(engine.holdsTurn(id)).toBe(false);
    } finally {
      live.close();
    }
  }, 240_000);

  // A command's output is drawn like the line that says a message is queued.
  it.each([
    ["a short message", STEER],
    ["a relayed message", `📨 Message from session 0000 (reviewer) [hop 2/48]:\n\n**Change** to \`step 4\` — café, naïve, 日本. It printed:\n❯ pnpm test\n\n\`\`\`bash\necho checked\n\`\`\`\n- ${STEER}\n\nThis message reached you in the middle of a turn. Take it into account, then carry on with that turn unless it tells you to stop.`],
    ["120 lines", `${Array.from({ length: 120 }, (_, i) => `note ${i + 1}: the weather was fair`).join("\n")}\n${STEER}`],
    ["one line of 6,000 characters", `${"The lighthouse keeper wrote down the weather. ".repeat(130)}${STEER}`],
  ] as const)("between two calls, after a command that printed \"Queued\", %s: no call moved", async (name, input) => {
    const id = `steer-live-queued-${input.length}`;
    const live = await liveEngine(id);
    const { engine, hooks, unclaimed, until } = live;
    try {
      const turn = engine.run(live.runOpts('Run these 4 Bash commands one at a time, in order, each in its own foreground Bash call, never in the background: `echo "Queued for delivery c1"`, `sleep 4; echo c2`, `sleep 16; echo c3`, `echo c4`. Then reply with exactly: FIRST-DONE, and after it any words that messages reaching you meanwhile ask you to add.'));
      expect(await until(() => hooks.filter((h) => h.event === "PreToolUse").length === 2, 60_000), name).toBe(true);
      const at = Date.now();
      expect(await engine.steer(id, input, { betweenCalls: true })).toBe("steered");
      // Seen queued, not let go by the 10 s limit.
      expect(Date.now() - at).toBeLessThan(10_000);
      expect(hooks.filter((h) => h.event === "PreToolUse")).toHaveLength(2);
      const result = await turn;
      for (const word of ["FIRST-DONE", "PINEAPPLE"]) expect(result.result).toContain(word);
      expect(hooks.filter((h) => h.event === "PostToolUse").map((h) => h.movedToBackground)).toEqual([false, false, false, false]);
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
      expect(unclaimed).toEqual([]);
    } finally {
      live.close();
    }
  }, 240_000);

  it("between two calls, in a turn that makes none: given back", async () => {
    const id = "steer-live-no-call";
    const live = await liveEngine(id);
    try {
      const turn = live.engine.run(live.runOpts("Write a 150-word essay about lighthouses. Use no tools. Start immediately."));
      expect(await live.until(() => live.engine.canSteer(id, { betweenCalls: true }), 60_000)).toBe(true);
      const outcome = live.engine.steer(id, STEER, { betweenCalls: true });
      expect((await turn).result).not.toContain("PINEAPPLE");
      expect(await outcome).toBe("withdrawn");
      expect(live.hooks.filter((h) => h.event === "UserPromptSubmit")).toHaveLength(1);
    } finally {
      live.close();
    }
  }, 240_000);

  it.skipIf(REMOTE !== undefined)("at once, during a short call: read in the turn at its next boundary", async () => {
    const id = "steer-live-at-once";
    const live = await liveEngine(id);
    const { engine, hooks, until } = live;
    try {
      const turn = engine.run(live.runOpts(TWO_CALLS.replaceAll("20000", "5000")));
      expect(engine.canSteer(id)).toBe(false);
      expect(await until(() => hooks.some((h) => h.event === "PreToolUse"), 60_000)).toBe(true);
      expect(await engine.steer(id, STEER)).toBe("steered");
      expect(engine.isTurnRunning(id)).toBe(true);
      const result = await turn;
      expect(result.result).toContain("PINEAPPLE");
      expect(hooks.filter((h) => h.event === "Stop")).toHaveLength(1);
    } finally {
      live.close();
    }
  }, 240_000);

  it.skipIf(REMOTE !== undefined)("a turn that ends before a tool boundary: the input runs as the next turn, and the session is held for it", async () => {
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

  it.skipIf(REMOTE !== undefined).each(["at a tool boundary", "while it is only writing"] as const)("a turn cut %s with an input still queued: the input is not lost", async (when) => {
    const tools = when === "at a tool boundary";
    const id = tools ? "steer-live-cut-tool" : "steer-live-cut-text";
    const live = await liveEngine(id);
    const { engine, hooks, until } = live;
    try {
      const turn = engine.run(live.runOpts(tools
        ? `Run exactly this Bash command in the foreground, never in the background: ${SLEEP}  Then run it a second time, also in the foreground, in a separate Bash call. Then reply with exactly: FIRST-DONE, and after it any words that messages reaching you meanwhile ask you to add.`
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
