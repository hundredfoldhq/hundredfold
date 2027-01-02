import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { readLaunch } from "./helpers/read-launch.js";

/**
 * The engine's remote branch.
 *
 * The guarantee under test is a negative one: for a remote employee, NOTHING is
 * ever spawned on the gateway — not the turn, not the dashboard's idle PTY, and
 * not a fallback. A regression here is invisible in the UI (a local `claude`
 * looks exactly like a remote one in the terminal pane) and would quietly clone
 * work onto the wrong machine, so it has to be held by a test.
 */

const REMOTE_STAGE = "/mnt/hundredfold-home/.hundredfold-remote-stage";
/** Per SESSION, not per host: gateway.json carries this spawn's tunnel port, so
 *  a home shared between sessions would let one prepare repoint another's live
 *  hook relay at a port with no tunnel behind it. */
const REMOTE_HOME = `${REMOTE_STAGE}/sessions/remote-sess`;
const REMOTE_SETTINGS = `${REMOTE_HOME}/tmp/settings.json`;
const REMOTE_MCP = `${REMOTE_HOME}/tmp/mcp.json`;
const REMOTE_ENV_FILE = `${REMOTE_HOME}/tmp/session-env.sh`;

const hoisted = vi.hoisted(() => ({
  spawns: [] as { bin: string; args: string[]; opts: any }[],
  prepareCalls: [] as any[],
  ensureCalls: [] as any[],
  proxyConstructions: 0,
  /** Everything written into any fake PTY, so a paste can be asserted against. */
  writes: [] as string[],
  /** Flipped by one test to prove an unready host never reaches pty.spawn. */
  ready: true as boolean,
  /** Set with `ready: false`: the host is up but the profile cannot run unattended. */
  profileProblem: false as boolean,
  /** Every attachment sent to the host, and what the copy command answered with. */
  sent: [] as { command: string; content: string; signal?: AbortSignal }[],
  sendFails: "",
  /** Holds the copy open until resolved. */
  sendWaits: undefined as Promise<void> | undefined,
}));

// ── node-pty ─────────────────────────────────────────────────────────────────
interface FakePty {
  pid: number;
  _exitCode: number | null;
  _exitCb?: (e: { exitCode: number }) => void;
  onData: (cb: (d: string) => void) => void;
  onExit: (cb: (e: { exitCode: number }) => void) => void;
  kill: () => void;
  write: (d: string) => void;
  resize: () => void;
  on: () => void;
}
vi.mock("node-pty", () => ({
  spawn: vi.fn((bin: string, args: string[], opts: any) => {
    hoisted.spawns.push({ bin, args, opts });
    const p: FakePty = {
      pid: 3000 + hoisted.spawns.length,
      _exitCode: null,
      onData() {},
      onExit(cb) { p._exitCb = cb; },
      kill() {},
      write(d: string) { hoisted.writes.push(d); },
      resize() {},
      on() {},
    };
    return p;
  }),
}));

// ── remote-stage ─────────────────────────────────────────────────────────────
// Only the two functions that would talk to a real host are replaced. The argv
// builder and its shell quoting stay REAL, so the assertions below are made
// against the command that would genuinely be sent.
vi.mock("../remote-stage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote-stage.js")>();
  return {
    ...actual,
    // Only the attachment copy is answered here; no test in this file runs ssh.
    sshRun: vi.fn(async (_destination: string, args: string[], opts: { stdin?: Buffer; signal?: AbortSignal } = {}) => {
      hoisted.sent.push({ command: args.join(" "), content: String(opts.stdin), signal: opts.signal });
      await hoisted.sendWaits;
      return hoisted.sendFails ? { code: 1, stdout: "", stderr: hoisted.sendFails } : { code: 0, stdout: "", stderr: "" };
    }),
    ensureRemoteReady: vi.fn(async (target: any, remote: any, opts: any) => {
      hoisted.ensureCalls.push({ target, remote, opts });
      if (!hoisted.ready) {
        return hoisted.profileProblem
          ? { ready: false, reason: "the Claude profile at /p on build-box is not signed in", profile: true }
          : { ready: false, reason: "build-box is not reachable" };
      }
      return {
        ready: true,
        facts: {
          home: "/home/builder",
          stageDir: REMOTE_STAGE,
          nodeBin: "/usr/bin/node",
          claudeBin: "/usr/local/bin/claude",
          hundredfoldVersion: "0.32.0",
          entryDir: "/usr/lib/hundredfold/src/mcp",
        },
      };
    }),
    // The warm-PTY path recomputes the session home from the host's cached
    // facts; the real cache is only filled by a real probe.
    cachedRemoteFacts: vi.fn(() => ({
      home: "/home/builder",
      stageDir: REMOTE_STAGE,
      nodeBin: "/usr/bin/node",
      claudeBin: "/usr/local/bin/claude",
      hundredfoldVersion: "0.32.0",
      entryDir: "/usr/lib/hundredfold/src/mcp",
    })),
    prepareRemoteSession: vi.fn(async (opts: any) => {
      hoisted.prepareCalls.push(opts);
      return {
        destination: "builder@build-box",
        tunnelPort: 44321,
        sessionHome: REMOTE_HOME,
        settingsPath: REMOTE_SETTINGS,
        envFilePath: REMOTE_ENV_FILE,
        ...(opts.resolvedMcp ? { mcpConfigPath: REMOTE_MCP } : {}),
      };
    }),
  };
});

// ── SSE proxy ────────────────────────────────────────────────────────────────
// Counting constructions is the direct measure of "startProxy was entered".
vi.mock("../sse-pty-proxy.js", () => ({
  MAIN_AGENT_SENTINEL: "<!-- hundredfold-main-agent:5c1f -->",
  SsePtyProxy: class {
    port = 0;
    constructor(_label: string, _onEvent: (e: unknown) => void, _opts?: unknown) {
      hoisted.proxyConstructions += 1;
    }
    async start() { return 41000; }
    stop() {}
  },
}));

import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { RemoteProfileNotReadyError } from "../../shared/remote-profile-error.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { HookRegistry } from "../../gateway/hook-registry.js";
import { USER_STOP_INTERRUPTION_REASON } from "../../sessions/interruption-reasons.js";
import { CLAUDE_SETTINGS_DIR, HUNDREDFOLD_HOME } from "../../shared/paths.js";
import { cleanupSessionSettings } from "../../shared/claude-settings.js";

const flush = () => new Promise((r) => setTimeout(r, 20));
const SID = "remote-sess";
const REMOTE_CONFIG = { root: "/srv/agents", mount: "/mnt/hundredfold-home" };
const TARGET = { remoteHost: "build-box", remoteUser: "builder", remoteCwd: "/srv/agents/proj" };

/** The remote command ssh would run — the last argv element, after `--`. */
function remoteCommandOf(args: string[]): string {
  // The remote command is simply the last argument, and it must sit directly
  // after the destination. The old helper asserted a `--` in front of it — which
  // is exactly the bug it should have caught: ssh consumes only the FIRST `--`,
  // so a second one reached the remote shell as `-- cd …` and every spawn died
  // with `/bin/bash: --: invalid option`. The test was green while the feature
  // could not start a single session.
  return readLaunch(args[args.length - 1]!);
}

/** The value the remote `claude` receives for a flag, read out of the quoted
 *  remote command string. */
function remoteFlagValue(cmd: string, flag: string): string | undefined {
  const m = cmd.match(new RegExp(`'${flag}' '([^']*)'`));
  return m ? m[1] : undefined;
}

describe("InteractiveClaudeEngine — remote branch", () => {
  let lifecycle: PtyLifecycleManager;
  let engine: InteractiveClaudeEngine;

  beforeEach(() => {
    hoisted.spawns.length = 0;
    hoisted.prepareCalls.length = 0;
    hoisted.ensureCalls.length = 0;
    hoisted.proxyConstructions = 0;
    hoisted.writes.length = 0;
    hoisted.sent.length = 0;
    hoisted.sendFails = "";
    hoisted.sendWaits = undefined;
    hoisted.ready = true;
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    // No turn here is ever settled by hooks — every assertion is made at the
    // spawn boundary — so the registry only has to accept the registration.
    const hookRegistry = { register: () => {}, unregister: () => {} } as any;
    engine = new InteractiveClaudeEngine(lifecycle, hookRegistry, {
      remote: () => REMOTE_CONFIG,
      gatewayPort: () => 8722,
    });
  });

  afterEach(() => {
    lifecycle.killAll();
    cleanupSessionSettings(CLAUDE_SETTINGS_DIR, SID);
  });

  // ── run() ──────────────────────────────────────────────────────────────────

  describe("a turn for a remote agent", () => {
    /** Kick off a remote turn and let it reach pty.spawn. The turn itself never
     *  settles (no hooks are fired); afterEach tears it down. */
    async function startRemoteTurn(extra: Record<string, unknown> = {}): Promise<void> {
      void engine.run({ sessionId: SID, prompt: "do the thing", cwd: "/tmp", ...TARGET, ...extra } as any)
        .catch(() => { /* the turn is abandoned by design */ });
      await flush();
    }

    it("spawns SSH, never a local claude", async () => {
      await startRemoteTurn();
      expect(hoisted.spawns).toHaveLength(1);
      const { bin, args } = hoisted.spawns[0];
      expect(path.basename(bin).replace(/\.exe$/i, "")).toBe("ssh");
      expect(path.basename(bin)).not.toMatch(/claude/);
      // Real ssh argv, built by the real builder.
      expect(args).toContain("-tt");
      expect(args.some((a, i) => a === "-o" && args[i + 1] === "BatchMode=yes")).toBe(true);
      expect(args.some((a, i) => a === "-o" && args[i + 1] === "ExitOnForwardFailure=yes")).toBe(true);
      expect(args[args.indexOf("-R") + 1]).toBe("44321:127.0.0.1:8722");
      expect(args).toContain("builder@build-box");
      // The gateway's own working directory is irrelevant; the remote command cds.
      expect(remoteCommandOf(args)).toContain("cd '/srv/agents/proj' &&");
    });

    it("never starts an SSE forward proxy", async () => {
      await startRemoteTurn();
      expect(hoisted.proxyConstructions).toBe(0);
      // The observable consequence: no base-url override reaches the child.
      const env = hoisted.spawns[0].opts.env as Record<string, string>;
      expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
      expect(env._CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL).toBeUndefined();
      // …nor the remote command, which is where the remote process's env is set.
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).not.toMatch(/ANTHROPIC_BASE_URL=/);
      expect(cmd).not.toMatch(/_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL/);
    });

    it("passes the REMOTE staged --settings path, not the gateway's", async () => {
      await startRemoteTurn();
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(remoteFlagValue(cmd, "--settings")).toBe(REMOTE_SETTINGS);
      // The gateway's own settings directory must appear nowhere in the command.
      expect(cmd).not.toContain(CLAUDE_SETTINGS_DIR);
    });

    // The remote command quotes every argv element on its own, so the deny list
    // reads as consecutive quoted words after the flag.
    const DENY_BASE = "'--disallowedTools' 'AskUserQuestion' 'ExitPlanMode'";

    it("denies the engine's built-in subagent tools on the remote claude by default", async () => {
      await startRemoteTurn();
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toContain(`${DENY_BASE} 'Agent' 'Task' 'Workflow'`);
    });

    it("leaves the subagent tools alone on the remote claude when the setting is off", async () => {
      lifecycle.killAll();
      const hookRegistry = { register: () => {}, unregister: () => {} } as any;
      engine = new InteractiveClaudeEngine(lifecycle, hookRegistry, {
        remote: () => REMOTE_CONFIG,
        gatewayPort: () => 8722,
        disableSubagents: () => false,
      });
      await startRemoteTurn();
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toContain(DENY_BASE);
      for (const tool of ["Agent", "Task", "Workflow"]) {
        expect(cmd, tool).not.toContain(`'${tool}'`);
      }
    });

    it("passes the REMOTE staged --mcp-config path, not the gateway's", async () => {
      await startRemoteTurn({ resolvedMcp: { mcpServers: { hundredfold: { command: "node", args: ["server.js"] } } } });
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(remoteFlagValue(cmd, "--mcp-config")).toBe(REMOTE_MCP);
      // The resolved set was handed to the stager so it could be remapped there.
      expect(hoisted.prepareCalls[0].resolvedMcp).toBeDefined();
      expect(hoisted.prepareCalls[0].gatewayPort).toBe(8722);
    });

    it("unsets the Anthropic billing variables on the remote side", async () => {
      await startRemoteTurn();
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]) {
        expect(cmd, key).toContain(`'-u' '${key}'`);
      }
      expect(cmd).toContain(`HUNDREDFOLD_HOME='${REMOTE_HOME}'`);
      // The session's identity comes from the staged file the command sources, never on the line itself.
      expect(cmd).toContain(`/tmp/session-env.sh'`);
      expect(cmd).not.toContain("HUNDREDFOLD_SESSION_");
    });

    // The instance's own bin/ reaches a remote session only
    // through the farm, and the operating instructions call `mem` by name. Off
    // PATH, a reviewer on another host looks for `~/.hundredfold/bin/mem`, finds no
    // `~/.hundredfold` there at all (the farm is deliberately named otherwise), and
    // concludes the company has no memory layer — three review rounds recorded
    // nothing that way.
    it("puts the instance's own bin/ on the remote PATH, after the node directory", async () => {
      await startRemoteTurn();
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toContain(`PATH='/usr/bin':'${REMOTE_HOME}/bin':"$PATH"`);
    });

    it("never wakes the host from a spawn path", async () => {
      await startRemoteTurn();
      expect(hoisted.ensureCalls[0].opts.allowWake).toBe(false);
    });

    /** A real file under the isolated gateway home, as a web upload would be. */
    function uploadedFile(name: string): string {
      const file = path.join(HUNDREDFOLD_HOME, "uploads", "2026-10-02", SID, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "bytes");
      return file;
    }

    // The gateway's own path names nothing on another host. What a remote
    // session CAN open is its staged home, a symlink farm over the mounted
    // gateway home, so the prompt names the file there.
    it("names an attachment at its staged-home path on a cold spawn, never the gateway path", async () => {
      const file = uploadedFile("a.png");
      void engine.run({ sessionId: SID, prompt: "look at this", cwd: "/tmp", ...TARGET, attachments: [file] } as any).catch(() => {});
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(1));

      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toContain(`${REMOTE_HOME}/uploads/2026-10-02/${SID}/a.png`);
      expect(cmd).not.toContain(HUNDREDFOLD_HOME);
    });

    // Only a turn with NO warm PTY reaches spawn(). With one adopted, run()
    // takes injectPrompt instead, which has its own suffix, so it needs the same
    // mapping. Assert against a genuinely warm PTY.
    it("names an attachment at its staged-home path when a warm PTY is adopted too", async () => {
      engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET } as any);
      await vi.waitFor(() => expect(engine.hasWarmPty(SID)).toBe(true));
      // An idle-spawned PTY has no persona yet, so the first real turn would
      // cold-respawn it. Mark it as already carrying one — the state a PTY is in
      // from the second turn on, which is the one that takes injectPrompt.
      (engine as any).spawnParams.set(SID, { model: undefined, effortLevel: undefined, appendApplied: true });
      const spawnsBefore = hoisted.spawns.length;
      const file = uploadedFile("b.png");

      void engine.run({ sessionId: SID, prompt: "two", cwd: "/tmp", ...TARGET, attachments: [file] } as any).catch(() => {});
      await vi.waitFor(() => expect(hoisted.writes.join("")).toContain("Attached files:"));

      const pasted = hoisted.writes.join("");
      expect(pasted).toContain(`${REMOTE_STAGE}/sessions/${SID}__claude/uploads/2026-10-02/${SID}/b.png`);
      expect(pasted).not.toContain(HUNDREDFOLD_HOME);
      expect(hoisted.spawns).toHaveLength(spawnsBefore);
    });

    const SCOPED = { remoteDepartment: "lab", remoteWorkArea: "/srv/agents/work" };
    const scopedCopy = (home: string, name: string) => new RegExp(`${home}/chat-attachments/[0-9a-f]{16}-${name}`);

    // A department-scoped session's home links nothing from the gateway's, so
    // the file has to be put there.
    it("sends a department-scoped session its attachment on a cold spawn, and names the copy", async () => {
      const file = uploadedFile("s.png");
      await startRemoteTurn({ ...SCOPED, attachments: [file] });
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(1));

      expect(hoisted.sent.map((s) => s.content)).toEqual(["bytes"]);
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toMatch(scopedCopy(REMOTE_HOME, "s\.png"));
      expect(cmd).not.toContain("uploads/2026-10-02");
    });

    it("sends it on a resumed turn pasted into a warm PTY too", async () => {
      const resumed = { ...TARGET, ...SCOPED };
      engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...resumed } as any);
      await vi.waitFor(() => expect(engine.hasWarmPty(SID)).toBe(true));
      (engine as any).spawnParams.set(SID, { model: undefined, effortLevel: undefined, appendApplied: true });
      const spawnsBefore = hoisted.spawns.length;
      const file = uploadedFile("w.csv");

      void engine.run({ sessionId: SID, prompt: "two", resumeSessionId: "eng-1", cwd: "/tmp", ...resumed, attachments: [file] } as any).catch(() => {});
      await vi.waitFor(() => expect(hoisted.writes.join("")).toContain("Attached files:"));

      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.writes.join("")).toMatch(scopedCopy(`${REMOTE_STAGE}/sessions/${SID}__claude`, "w\.csv"));
      expect(hoisted.spawns).toHaveLength(spawnsBefore);
    });

    describe("with the copy for a warm PTY held open", () => {
      let registry: HookRegistry;
      let release!: () => void;
      const hook = (name: string, extra: Record<string, unknown> = {}) => registry.deliver(SID, { hook_event_name: name, ...extra } as any);
      const pasted = () => hoisted.writes.join("");

      beforeEach(() => {
        registry = new HookRegistry(30_000, 5_000, 2_000);
        engine = new InteractiveClaudeEngine(lifecycle, registry, { remote: () => REMOTE_CONFIG, gatewayPort: () => 8722 });
        hoisted.sendWaits = new Promise<void>((resolve) => { release = resolve; });
      });
      afterEach(() => { release(); registry.dispose?.(); });

      /** A chat turn on a warm PTY, up to its attachment's copy. */
      async function copying(prompt = "from the chat"): Promise<{ turn: Promise<any> }> {
        const resumed = { ...TARGET, ...SCOPED };
        engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...resumed } as any);
        await vi.waitFor(() => expect(engine.hasWarmPty(SID)).toBe(true));
        (engine as any).spawnParams.set(SID, { model: undefined, effortLevel: undefined, appendApplied: true });
        const turn = engine.run({ sessionId: SID, prompt, resumeSessionId: "eng-1", cwd: "/tmp", ...resumed, attachments: [uploadedFile("h.csv")] } as any);
        await vi.waitFor(() => expect(hoisted.sent).toHaveLength(1));
        return { turn };
      }

      it("waits for a turn typed in the terminal meanwhile, and answers with its own reply", async () => {
        const { turn } = await copying();
        expect(engine.turnProgress(SID)?.awaitingSubmit).toBe(false);
        hook("UserPromptSubmit", { prompt: "typed" });
        release();
        await flush();
        expect(pasted()).not.toContain("from the chat");
        expect(engine.turnProgress(SID)?.waitingForTerminalTurn).toBe(true);

        hook("Stop", { last_assistant_message: "typed answer" });
        await vi.waitFor(() => expect(pasted()).toContain("from the chat"), 5_000);
        hook("UserPromptSubmit", { prompt: "from the chat" });
        hook("Stop", { last_assistant_message: "chat answer" });
        expect(await turn).toMatchObject({ result: "chat answer" });
      });

      it("still sends a slash command when a typed turn ends during the copy", async () => {
        const { turn } = await copying("/compact");
        hook("UserPromptSubmit", { prompt: "typed" });
        hook("Stop", { last_assistant_message: "typed answer" });
        release();

        await vi.waitFor(() => expect(pasted()).toContain("/compact"), 5_000);
        hook("PostCompact", { trigger: "manual" });
        expect((await turn).error).toBeUndefined();
      });

      it("ends only the copy when stopped while a typed turn runs", async () => {
        const { turn } = await copying();
        hook("UserPromptSubmit", { prompt: "typed" });
        engine.kill(SID, USER_STOP_INTERRUPTION_REASON);
        expect(hoisted.sent[0].signal).toBeDefined();
        await vi.waitFor(() => expect(hoisted.sent[0].signal!.aborted).toBe(true));
        release();

        expect((await turn).error).toMatch(/^Interrupted/);
        expect(engine.hasWarmPty(SID)).toBe(true);
        expect(pasted()).not.toContain("from the chat");
      });

      it("releases the PTY when stopped with nothing typed", async () => {
        const { turn } = await copying();
        engine.kill(SID, USER_STOP_INTERRUPTION_REASON);
        release();
        expect((await turn).error).toMatch(/^Interrupted/);
        expect(engine.hasWarmPty(SID)).toBe(false);
      });
    });

    it("spawns nothing for a turn stopped while its attachment was being sent", async () => {
      let release!: () => void;
      hoisted.sendWaits = new Promise<void>((resolve) => { release = resolve; });
      const file = uploadedFile("x.png");
      const run = engine.run({ sessionId: SID, prompt: "look", cwd: "/tmp", ...TARGET, ...SCOPED, attachments: [file] } as any);
      await vi.waitFor(() => expect(hoisted.sent).toHaveLength(1));

      engine.kill(SID, "Interrupted: stopped");
      await vi.waitFor(() => expect(hoisted.sent[0].signal?.aborted).toBe(true));
      release();

      await expect(run).resolves.toMatchObject({ error: "Interrupted: stopped" });
      expect(hoisted.spawns).toHaveLength(0);
    });

    it("says so in the turn's notices and in the message when the copy fails", async () => {
      let onHook: ((hook: Record<string, unknown>) => unknown) | undefined;
      const hookRegistry = { register: (_id: string, cb: typeof onHook) => { onHook = cb; }, unregister: () => {} } as any;
      engine = new InteractiveClaudeEngine(lifecycle, hookRegistry, { remote: () => REMOTE_CONFIG, gatewayPort: () => 8722 });
      hoisted.sendFails = "No space left on device";
      const file = uploadedFile("f.png");
      const run = engine.run({ sessionId: SID, prompt: "look", cwd: "/tmp", ...TARGET, ...SCOPED, attachments: [file] } as any);
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(1));

      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toContain("Not readable here:");
      expect(cmd).not.toContain("Attached files:");

      onHook!({ hook_event_name: "SessionStart", session_id: "eng-1" });
      onHook!({ hook_event_name: "Stop", session_id: "eng-1", last_assistant_message: "done" });
      const result = await run;
      expect(result.notices).toEqual([expect.stringContaining('Could not deliver to the remote host: "f.png" (No space left on device).')]);
    });

    it("runs without a refused file held from an interrupted message, and tells the agent", async () => {
      const secret = path.join(HUNDREDFOLD_HOME, "tmp", "token.txt");
      fs.mkdirSync(path.dirname(secret), { recursive: true });
      fs.writeFileSync(secret, "0123456789");

      void engine.run({ sessionId: SID, prompt: "x", cwd: "/tmp", ...TARGET, attachments: [secret], heldAttachments: [secret] } as any).catch(() => {});
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(1));
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(cmd).toContain('Not readable here: "token.txt"');
      expect(cmd).not.toContain("Attached files:");
    });

    it("rejects the turn, spawning nothing, for a copied attachment the file-read policy refuses", async () => {
      const secret = path.join(HUNDREDFOLD_HOME, "tmp", "mcp", "sess-1.json");
      fs.mkdirSync(path.dirname(secret), { recursive: true });
      fs.writeFileSync(secret, "{}");

      await expect(engine.run({ sessionId: SID, prompt: "x", cwd: "/tmp", ...TARGET, attachments: [secret] } as any))
        .rejects.toThrow(/sess-1\.json.*credential or session-config/i);
      expect(hoisted.spawns).toHaveLength(0);
    });

    it("fails the turn, spawning nothing, when the message and system prompt overflow one remote argument", async () => {
      // Each fits on its own; the remote command line carries both, as ONE
      // argument to ssh and to the remote shell.
      await expect(engine.run({
        sessionId: SID, prompt: "m".repeat(70_000), systemPrompt: "s".repeat(70_000), cwd: "/tmp", ...TARGET,
      } as any)).rejects.toThrow(/the remote command line \(the message and the system prompt together\) is 140,\d{3} bytes, over the operating system's limit of 131,071 bytes/);
      expect(hoisted.spawns).toHaveLength(0);
      // Refused before staging, which would repoint the session's hook relay.
      expect(hoisted.prepareCalls).toHaveLength(0);
    });

    it("refuses to spawn when the target escapes the configured remote.root", async () => {
      await expect(engine.run({
        sessionId: SID,
        prompt: "hi",
        cwd: "/tmp",
        remoteHost: "build-box",
        remoteCwd: "/srv/agents-evil/proj",
      } as any)).rejects.toThrow(/Refusing to spawn a remote session/);
      expect(hoisted.spawns).toHaveLength(0);
    });

    it("fails the turn instead of falling back to the gateway when the host is not ready", async () => {
      hoisted.ready = false;
      await expect(engine.run({ sessionId: SID, prompt: "hi", cwd: "/tmp", ...TARGET } as any))
        .rejects.toThrow(/remote host not ready/);
      expect(hoisted.spawns).toHaveLength(0);
    });

    it("says when it is the profile, not the host, that is not ready, so a fallback walk can move on", async () => {
      hoisted.ready = false;
      hoisted.profileProblem = true;
      try {
        const run = engine.run({ sessionId: SID, prompt: "hi", cwd: "/tmp", ...TARGET } as any);
        await expect(run).rejects.toBeInstanceOf(RemoteProfileNotReadyError);
        await expect(run).rejects.toThrow(/remote host not ready: the Claude profile at \/p on build-box is not signed in/);
        hoisted.profileProblem = false;
        await expect(engine.run({ sessionId: SID, prompt: "hi", cwd: "/tmp", ...TARGET } as any)).rejects.not.toBeInstanceOf(RemoteProfileNotReadyError);
        expect(hoisted.spawns).toHaveLength(0);
      } finally {
        hoisted.profileProblem = false;
      }
    });

    it("a purely local agent is unaffected — local claude, with a proxy", async () => {
      void engine.run({ sessionId: "local-sess", prompt: "hi", cwd: "/tmp" } as any).catch(() => {});
      await flush();
      expect(hoisted.spawns).toHaveLength(1);
      expect(path.basename(hoisted.spawns[0].bin).replace(/\.exe$/i, "")).toBe("claude");
      expect(hoisted.proxyConstructions).toBe(1);
      expect(hoisted.prepareCalls).toHaveLength(0);
      cleanupSessionSettings(CLAUDE_SETTINGS_DIR, "local-sess");
    });
  });

  // ── ensureIdleSpawn() ──────────────────────────────────────────────────────

  describe("the dashboard's idle PTY", () => {
    it("goes over SSH for a remote agent — it must not relocate the session to the gateway", async () => {
      // The invisible regression this guards: a locally-spawned idle PTY is
      // adopted as the warm PTY, so the NEXT real turn pastes its prompt into a
      // gateway-local claude and the employee quietly runs here after all.
      engine.ensureIdleSpawn(SID, { ...TARGET, cols: 100, rows: 30, engineSessionId: "cc-1" } as any);
      await flush();
      expect(hoisted.spawns).toHaveLength(1);
      const { bin, args, opts } = hoisted.spawns[0];
      expect(path.basename(bin).replace(/\.exe$/i, "")).toBe("ssh");
      expect(args).toContain("-tt");
      expect(opts.cols).toBe(100);
      expect(opts.rows).toBe(30);
      const cmd = remoteCommandOf(args);
      expect(cmd).toContain("cd '/srv/agents/proj' &&");
      expect(remoteFlagValue(cmd, "--resume")).toBe("cc-1");
      expect(hoisted.proxyConstructions).toBe(0);
    });

    it("uses the REMOTE staged --settings path for the idle PTY too", async () => {
      engine.ensureIdleSpawn(SID, { ...TARGET } as any);
      await flush();
      const cmd = remoteCommandOf(hoisted.spawns[0].args);
      expect(remoteFlagValue(cmd, "--settings")).toBe(REMOTE_SETTINGS);
      expect(cmd).not.toContain(CLAUDE_SETTINGS_DIR);
    });

    it("adopts the ssh PTY as the session's warm PTY", async () => {
      engine.ensureIdleSpawn(SID, { ...TARGET } as any);
      await flush();
      expect(lifecycle.getWarm(SID)).toBeDefined();
    });

    it("files an idle PTY under the host it runs on", async () => {
      engine.ensureIdleSpawn(SID, { ...TARGET } as any);
      engine.ensureIdleSpawn("local-idle", { cwd: "/tmp" } as any);
      await vi.waitFor(() => expect(lifecycle.idleCandidates()).toHaveLength(2));
      const hostOf = (id: string) => lifecycle.idleCandidates().find((c) => c.sessionId === id)?.hostKey;
      expect(hostOf(SID)).toBe("build-box");
      expect(hostOf("local-idle")).toBe("local");
      cleanupSessionSettings(CLAUDE_SETTINGS_DIR, "local-idle");
    });

    it("stages NOTHING when a turn claims the session mid-preparation", async () => {
      // The guards at the top of ensureIdleSpawn are synchronous; this covers
      // the multi-second staging window they cannot see into. Staging probes a
      // fresh tunnel port and writes it into the session's gateway.json, which
      // the hook relay re-reads on EVERY hook — so staging and only then
      // discovering a turn owns the session repoints that turn's relay at a
      // port this (abandoned) spawn was never going to open a tunnel on. The
      // relay swallows a failed POST by design, so the turn would run to
      // completion with no Stop, no PreToolUse policy, and nothing reported.
      const { ensureRemoteReady } = await import("../remote-stage.js");
      (ensureRemoteReady as any).mockImplementationOnce(async () => {
        // A real turn wins the session while readiness is still being checked.
        lifecycle.adopt(SID, { kill: () => {}, write: () => {}, resize: () => {} } as any);
        return {
          ready: true,
          facts: {
            home: "/home/builder", stageDir: REMOTE_STAGE, nodeBin: "/usr/bin/node",
            claudeBin: "/usr/local/bin/claude", hundredfoldVersion: "0.32.0", entryDir: "/usr/lib/hundredfold/src/mcp",
          },
        };
      });
      engine.ensureIdleSpawn(SID, { ...TARGET } as any);
      await flush();
      expect(hoisted.prepareCalls).toHaveLength(0);
      expect(hoisted.spawns).toHaveLength(0);
    });

    it("spawns nothing at all when the remote host is not ready", async () => {
      hoisted.ready = false;
      engine.ensureIdleSpawn(SID, { ...TARGET } as any);
      await flush();
      expect(hoisted.spawns).toHaveLength(0);
      expect(lifecycle.getWarm(SID)).toBeUndefined();
    });

    it("a local agent's idle PTY still spawns claude locally", async () => {
      engine.ensureIdleSpawn("local-idle", { cwd: "/tmp" } as any);
      await flush();
      expect(hoisted.spawns).toHaveLength(1);
      expect(path.basename(hoisted.spawns[0].bin).replace(/\.exe$/i, "")).toBe("claude");
      expect(hoisted.prepareCalls).toHaveLength(0);
      cleanupSessionSettings(CLAUDE_SETTINGS_DIR, "local-idle");
    });
  });
});

/**
 * Which Claude Code profile a remote session runs as.
 *
 * A profile-manager wrapper (`cpm`, and friends) would also set
 * CLAUDE_CONFIG_DIR — but it unsets every CLAUDE_* variable first, stripping
 * the three the session depends on. So the variable is set here instead, and
 * the plain binary is used.
 */
describe("InteractiveClaudeEngine — claude profile", () => {
  let lifecycle: PtyLifecycleManager;

  function engineWith(remote: Record<string, unknown>): InteractiveClaudeEngine {
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    const hookRegistry = { register: () => {}, unregister: () => {} } as any;
    return new InteractiveClaudeEngine(lifecycle, hookRegistry, {
      remote: () => remote as any,
      gatewayPort: () => 8722,
    });
  }

  async function remoteCommandFor(
    remote: Record<string, unknown>,
    target: Record<string, unknown> = {},
  ): Promise<string> {
    const engine = engineWith(remote);
    void engine.run({ sessionId: SID, prompt: "go", cwd: "/tmp", ...TARGET, ...target } as any)
      .catch(() => { /* abandoned by design */ });
    await flush();
    return remoteCommandOf(hoisted.spawns[0].args);
  }

  beforeEach(() => {
    hoisted.spawns.length = 0;
    hoisted.prepareCalls.length = 0;
    hoisted.ensureCalls.length = 0;
    hoisted.ready = true;
  });
  afterEach(() => {
    lifecycle?.killAll();
    cleanupSessionSettings(CLAUDE_SETTINGS_DIR, SID);
  });

  it("sets CLAUDE_CONFIG_DIR from the instance-wide default", async () => {
    const cmd = await remoteCommandFor({ ...REMOTE_CONFIG, claudeConfigDir: "/home/u/.claude-profiles/personal" });
    expect(cmd).toContain("CLAUDE_CONFIG_DIR='/home/u/.claude-profiles/personal'");
    // The variables a wrapper would have stripped must survive.
    expect(cmd).toContain("CLAUDE_CODE_RESUME_TOKEN_THRESHOLD=");
    expect(cmd).toContain("CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=");
  });

  it("lets the agent's own profile win", async () => {
    const cmd = await remoteCommandFor(
      { ...REMOTE_CONFIG, claudeConfigDir: "/home/u/.claude-profiles/personal" },
      { remoteClaudeConfigDir: "/home/u/.claude-profiles/alt" },
    );
    expect(cmd).toContain("CLAUDE_CONFIG_DIR='/home/u/.claude-profiles/alt'");
    expect(cmd).not.toContain("personal");
  });

  it("UNSETS an inherited CLAUDE_CONFIG_DIR when no profile is configured", async () => {
    // Otherwise a value in the remote login environment would silently pick the
    // profile — and so the credentials and trust state — that a session runs
    // with. Which profile is used is always explicit or the user's default.
    const cmd = await remoteCommandFor(REMOTE_CONFIG);
    expect(cmd).toContain("'-u' 'CLAUDE_CONFIG_DIR'");
    expect(cmd).not.toContain("CLAUDE_CONFIG_DIR=");
  });

  it("passes the resolved profile to the staging step, so the trust seed matches", async () => {
    // The seed and the session must agree; if they don't, the seed writes a
    // .claude.json the session never opens and the first turn hangs.
    await remoteCommandFor({ ...REMOTE_CONFIG, claudeConfigDir: "/home/u/.claude-profiles/personal" });
    expect(hoisted.ensureCalls[0].remote.claudeConfigDir).toBe("/home/u/.claude-profiles/personal");
  });
});

/**
 * A remote session moved onto a remote account (and back) changes the profile
 * directory it runs on. A warm PTY keeps the directory it was spawned with, so a
 * launch asking for another one must replace it, as for a local profile.
 */
describe("a warm remote PTY and the profile directory a launch asks for", () => {
  let lifecycle: PtyLifecycleManager;
  let engine: InteractiveClaudeEngine;
  const OWN = "/home/builder/.claude-a";
  const SPARE = "/home/builder/.claude-b";

  beforeEach(() => {
    hoisted.spawns.length = 0;
    hoisted.writes.length = 0;
    hoisted.ready = true;
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    engine = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any, { remote: () => REMOTE_CONFIG, gatewayPort: () => 8722 });
  });
  afterEach(() => {
    lifecycle.killAll();
    cleanupSessionSettings(CLAUDE_SETTINGS_DIR, SID);
  });

  /** A warm PTY on `dir`, carrying its persona, the state a PTY is in from the second turn on. */
  async function warmOn(dir: string): Promise<void> {
    engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET, remoteClaudeConfigDir: dir } as any);
    await vi.waitFor(() => expect(engine.hasWarmPty(SID)).toBe(true));
    (engine as any).spawnParams.set(SID, { ...(engine as any).spawnParams.get(SID), appendApplied: true });
  }
  const dirOf = (index: number) => remoteFlagValue(remoteCommandOf(hoisted.spawns[index].args), "CLAUDE_CONFIG_DIR") ?? remoteCommandOf(hoisted.spawns[index].args).match(/CLAUDE_CONFIG_DIR='([^']*)'/)?.[1];

  it("takes the next turn in the same process while the directory stays", async () => {
    await warmOn(OWN);
    void engine.run({ sessionId: SID, prompt: "two", cwd: "/tmp", ...TARGET, remoteClaudeConfigDir: OWN } as any).catch(() => {});
    await vi.waitFor(() => expect(hoisted.writes.join("")).toContain("two"));
    expect(hoisted.spawns).toHaveLength(1);
  });

  it("respawns on the substitute's directory when a turn asks for it", async () => {
    await warmOn(OWN);
    void engine.run({ sessionId: SID, prompt: "on spare", cwd: "/tmp", ...TARGET, remoteClaudeConfigDir: SPARE } as any).catch(() => {});
    await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(2));
    expect(dirOf(1)).toBe(SPARE);
    expect((engine as any).spawnParams.get(SID).profileKey).toBe(`remote:${SPARE}`);
  });

  it("respawns on its own directory when the window has ended and a turn asks for it again", async () => {
    await warmOn(SPARE);
    void engine.run({ sessionId: SID, prompt: "back home", cwd: "/tmp", ...TARGET, remoteClaudeConfigDir: OWN } as any).catch(() => {});
    await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(2));
    expect(dirOf(1)).toBe(OWN);
  });

  it("drops an idle PTY on another directory before the terminal view attaches", async () => {
    await warmOn(OWN);
    engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET, remoteClaudeConfigDir: SPARE } as any);
    await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(2));
    expect(dirOf(1)).toBe(SPARE);
  });

  it("leaves an idle PTY on the same directory alone", async () => {
    await warmOn(OWN);
    engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET, remoteClaudeConfigDir: OWN } as any);
    await flush();
    expect(hoisted.spawns).toHaveLength(1);
  });

  describe("with the directory inherited from the instance-wide setting", () => {
    let shared: string | undefined;
    beforeEach(() => {
      shared = OWN;
      engine = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any, {
        remote: () => ({ ...REMOTE_CONFIG, claudeConfigDir: shared }),
        gatewayPort: () => 8722,
      });
    });

    /** A warm PTY for a target that names no directory of its own. */
    async function warmInherited(): Promise<void> {
      engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET } as any);
      await vi.waitFor(() => expect(engine.hasWarmPty(SID)).toBe(true));
      (engine as any).spawnParams.set(SID, { ...(engine as any).spawnParams.get(SID), appendApplied: true });
    }
    const runInherited = (prompt: string) => void engine.run({ sessionId: SID, prompt, cwd: "/tmp", ...TARGET } as any).catch(() => {});

    it("records the inherited directory as the PTY's profile", async () => {
      await warmInherited();
      expect((engine as any).spawnParams.get(SID).profileKey).toBe(`remote:${OWN}`);
    });

    it("takes the next turn in the same process while the setting stays", async () => {
      await warmInherited();
      runInherited("two");
      await vi.waitFor(() => expect(hoisted.writes.join("")).toContain("two"));
      expect(hoisted.spawns).toHaveLength(1);
    });

    it("respawns on the new directory when the setting changes between turns", async () => {
      await warmInherited();
      shared = SPARE;
      runInherited("after the change");
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(2));
      expect(dirOf(1)).toBe(SPARE);
      expect((engine as any).spawnParams.get(SID).profileKey).toBe(`remote:${SPARE}`);
    });

    it("respawns when the setting is cleared, onto the remote user's default", async () => {
      await warmInherited();
      shared = undefined;
      runInherited("after the clear");
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(2));
      expect(dirOf(1)).toBeUndefined();
      expect((engine as any).spawnParams.get(SID).profileKey).toBe("remote:");
    });

    it("drops an idle PTY when the setting changes before the terminal view attaches", async () => {
      await warmInherited();
      shared = SPARE;
      engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET } as any);
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(2));
      expect(dirOf(1)).toBe(SPARE);
    });

    /** The setting flips while the host is being staged, after the launch has read it. */
    async function flipDuringStaging(to: string): Promise<void> {
      const { ensureRemoteReady } = await import("../remote-stage.js");
      const real = (ensureRemoteReady as any).getMockImplementation();
      (ensureRemoteReady as any).mockImplementationOnce(async (...args: unknown[]) => {
        const out = await real(...args);
        shared = to;
        return out;
      });
    }

    it("records the directory a turn's spawn ran under when the setting flips during staging", async () => {
      await flipDuringStaging(SPARE);
      runInherited("one");
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(1));
      expect(dirOf(0)).toBe(OWN);
      expect((engine as any).spawnParams.get(SID).profileKey).toBe(`remote:${OWN}`);
    });

    it("records the directory an idle spawn ran under when the setting flips during staging", async () => {
      await flipDuringStaging(SPARE);
      engine.ensureIdleSpawn(SID, { engineSessionId: "eng-1", cols: 80, rows: 24, ...TARGET } as any);
      await vi.waitFor(() => expect(hoisted.spawns).toHaveLength(1));
      expect(dirOf(0)).toBe(OWN);
      expect((engine as any).spawnParams.get(SID).profileKey).toBe(`remote:${OWN}`);
    });

    it("leaves a PTY with its own directory alone when only the setting changes", async () => {
      await warmOn(SPARE);
      shared = "/home/builder/.claude-c";
      void engine.run({ sessionId: SID, prompt: "own", cwd: "/tmp", ...TARGET, remoteClaudeConfigDir: SPARE } as any).catch(() => {});
      await vi.waitFor(() => expect(hoisted.writes.join("")).toContain("own"));
      expect(hoisted.spawns).toHaveLength(1);
    });
  });
});

/**
 * The ssh argv shape.
 *
 * This is the regression that took the whole feature down: ssh's option parsing
 * consumes only the FIRST `--` it encounters and passes any later one straight
 * into the remote command. With one before the destination (the guard against a
 * host like `-oProxyCommand=…`) and one after, the remote shell received a
 * command beginning `-- cd …` and answered `/bin/bash: --: invalid option`, so
 * no session could ever start. Asserted as an invariant on the argv rather than
 * a spot-check, because a spot-check is what missed it.
 */
describe("ssh argv — option-terminator placement", () => {
  let lifecycle: PtyLifecycleManager;
  let engine: InteractiveClaudeEngine;

  beforeEach(() => {
    hoisted.spawns.length = 0;
    hoisted.ready = true;
    lifecycle = new PtyLifecycleManager({ maxLivePtys: 10 });
    engine = new InteractiveClaudeEngine(lifecycle, { register: () => {}, unregister: () => {} } as any, {
      remote: () => REMOTE_CONFIG as any,
      gatewayPort: () => 8722,
    });
  });
  afterEach(() => {
    lifecycle.killAll();
    cleanupSessionSettings(CLAUDE_SETTINGS_DIR, SID);
  });

  it("passes exactly one `--`, and it comes before the destination", async () => {
    void engine.run({ sessionId: SID, prompt: "go", cwd: "/tmp", ...TARGET } as any).catch(() => {});
    await flush();
    const { args } = hoisted.spawns[0];
    const terminators = args.filter((a) => a === "--");
    expect(terminators).toHaveLength(1);
    expect(args.indexOf("--")).toBeLessThan(args.indexOf("builder@build-box"));
  });

  it("puts the remote command immediately after the destination", async () => {
    void engine.run({ sessionId: SID, prompt: "go", cwd: "/tmp", ...TARGET } as any).catch(() => {});
    await flush();
    const { args } = hoisted.spawns[0];
    const destIndex = args.indexOf("builder@build-box");
    expect(args).toHaveLength(destIndex + 2);
    // Nothing between them, and the command is a real command — not `--`.
    expect(readLaunch(args[destIndex + 1]!)).toMatch(/^cd '/);
  });
});
