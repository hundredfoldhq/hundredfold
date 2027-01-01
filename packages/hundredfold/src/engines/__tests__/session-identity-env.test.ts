import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Every engine gives a session's process its id and the gateway's proof of it, `HUNDREDFOLD_SESSION_CAPABILITY`:
 * that session's own, whatever the gateway's own environment holds. A held session gets the id only. Each case drives
 * a real session row through the engine's own env builder. The remote session-env.sh and argv are covered in
 * remote-session-identity.test.ts.
 */

const spawned = vi.hoisted(() => [] as Array<{ bin: string; args: string[]; env: Record<string, string> }>);

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn((bin: string, args: string[], options: { env?: Record<string, string> }) => {
      spawned.push({ bin, args, env: options.env ?? {} });
      const proc = new EventEmitter() as EventEmitter & Record<string, unknown>;
      Object.assign(proc, {
        stdin: Object.assign(new PassThrough(), { end() {} }),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: 4242, exitCode: null, killed: false, kill: () => true, unref() {},
      });
      return proc;
    }),
  };
});

import { createSession, deleteSession } from "../../sessions/registry.js";
import { sessionIdentityEnv } from "../../sessions/identity-env.js";
import { ensureSessionCapability, verifySessionCapability } from "../../mcp/identity.js";
import { buildEngineChildEnv } from "../../shared/child-env.js";
import { cleanEnv, localOpencodeLaunch, opencodeDiscoveryEnv } from "../opencode-launch.js";
import { codexChildEnv } from "../codex.js";
import { CodexInteractiveEngine } from "../codex-interactive.js";
import { GrokEngine } from "../grok.js";
import { GrokInteractiveEngine } from "../grok-interactive.js";
import { HermesInteractiveEngine } from "../hermes-interactive.js";
import { HermesAcpEngine } from "../hermes-acp.js";
import { PiEngine } from "../pi.js";
import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { MusecodeEngine } from "../musecode.js";
import { MusecodeInteractiveEngine } from "../musecode-interactive.js";
import { buildAntigravityPtyEnv } from "../antigravity.js";
import { AntigravityHeadlessEngine } from "../antigravity-headless.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";

const ID = "HUNDREDFOLD_SESSION_ID";
const CAPABILITY = "HUNDREDFOLD_SESSION_CAPABILITY";

const sessionIds: string[] = [];
let lifecycle: PtyLifecycleManager;

function session(engine: string, held = false): string {
  const created = createSession({
    engine, source: "web", sourceRef: `web:${engine}:${sessionIds.length}`,
    ...(held ? { held: { person: "member-1", toolset: "held-chat" as const, tools: [] } } : {}),
  });
  sessionIds.push(created.id);
  return created.id;
}

const claudeEngine = () => new InteractiveClaudeEngine(lifecycle, { register() {}, unregister() {} } as never) as any;

/** What each engine starts a session's process with, by the engine's own builder. */
const ENGINES: Record<string, (sessionId: string) => Record<string, string> | Promise<Record<string, string>>> = {
  "claude": (id) => claudeEngine().buildPtyEnv(id),
  "claude, the ssh client of a remote one": (id) => claudeEngine().buildPtyEnv(id, { sshClient: true }),
  "codex, headless": (id) => codexChildEnv(process.env, id),
  "codex, interactive": (id) => (new CodexInteractiveEngine(lifecycle) as any).buildEnv(id),
  "opencode (server and terminal view start from this)": (id) => cleanEnv(id, { disableFff: true }),
  "opencode, one turn": (id) => localOpencodeLaunch({ prompt: "hi", cwd: process.cwd(), sessionId: id } as never, id, { disableFff: true }).env,
  "pi": (id) => (new PiEngine() as any).buildCleanEnv(id),
  "grok, headless": (id) => (new GrokEngine() as any).buildCleanEnv(id),
  "grok, interactive": (id) => (new GrokInteractiveEngine(lifecycle) as any).buildEnv(id),
  "hermes, interactive": (id) => (new HermesInteractiveEngine(lifecycle) as any).buildEnv(id),
  "hermes, ACP": (id) => {
    spawned.length = 0;
    (new HermesAcpEngine() as any).spawnProc("hermes", process.cwd(), id);
    return spawned[0]!.env;
  },
  "musecode, headless": (id) => {
    spawned.length = 0;
    (new MusecodeEngine() as any).spawnHost({ prompt: "hi", cwd: process.cwd(), sessionId: id }, id, {});
    return spawned[0]!.env;
  },
  "musecode, interactive": (id) => (new MusecodeInteractiveEngine(lifecycle) as any).buildEnv(id),
  "antigravity, interactive": (id) => buildAntigravityPtyEnv(id),
  "antigravity, headless": async (id) => {
    spawned.length = 0;
    const engine = new AntigravityHeadlessEngine();
    void engine.run({ prompt: "hi", cwd: process.cwd(), sessionId: id } as never).catch(() => {});
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    engine.kill(id);
    return spawned[0]!.env;
  },
};

beforeEach(() => {
  spawned.length = 0;
  lifecycle = new PtyLifecycleManager({ maxLivePtys: 4 });
});

afterEach(() => {
  lifecycle.killAll();
  for (const id of sessionIds.splice(0)) deleteSession(id);
  vi.unstubAllEnvs();
});

/** The gateway started from inside another session's shell, so its own environment holds that session's pair. */
function gatewayInsideASession(): { id: string; capability: string } {
  const id = session("claude");
  const capability = ensureSessionCapability(id);
  vi.stubEnv(ID, id);
  vi.stubEnv(CAPABILITY, capability);
  return { id, capability };
}

describe("the identity each engine gives a session's process", () => {
  for (const [name, envOf] of Object.entries(ENGINES)) {
    it(`${name}: the session's own id and capability, and no other session's`, async () => {
      const outer = gatewayInsideASession();
      const [first, second] = [session("claude"), session("claude")];
      const envs = [await envOf(first), await envOf(second)];

      for (const [index, sessionId] of [first, second].entries()) {
        const env = envs[index]!;
        expect(env[ID]).toBe(sessionId);
        expect(verifySessionCapability(sessionId, env[CAPABILITY] ?? "")).toBe(true);
        expect(Object.values(env)).not.toContain(outer.capability);
        expect(Object.values(env)).not.toContain(envs[1 - index]![CAPABILITY]);
      }
      expect(spawned.flatMap((call) => call.args).join("\n")).not.toContain(envs[1]![CAPABILITY]);
    });
  }

  for (const name of ["claude", "opencode (server and terminal view start from this)", "opencode, one turn"]) {
    it(`${name}: a held session gets its id and no capability, inherited or its own`, async () => {
      gatewayInsideASession();
      const held = session("claude", true);
      const env = await ENGINES[name]!(held);
      expect(env[ID]).toBe(held);
      expect(env).not.toHaveProperty(CAPABILITY);
    });
  }

  it("claude: a turn that says it is held gets no capability", () => {
    expect(claudeEngine().buildPtyEnv(session("claude"), { held: true })).not.toHaveProperty(CAPABILITY);
  });

  it("gives neither variable to a child that belongs to no session", () => {
    gatewayInsideASession();
    for (const env of [buildEngineChildEnv(process.env), buildEngineChildEnv(process.env, { scopedSession: true }), opencodeDiscoveryEnv({ engines: {} } as never), claudeEngine().buildPtyEnv(undefined)]) {
      expect(env).not.toHaveProperty(ID);
      expect(env).not.toHaveProperty(CAPABILITY);
    }
    expect(sessionIdentityEnv(undefined)).toEqual({});
  });
});
