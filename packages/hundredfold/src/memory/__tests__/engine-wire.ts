/**
 * What each engine puts on the wire for one turn: the real engine class is run with the turn's `EngineRunOpts`, and
 * only the process under it is faked. The file using this mocks `node:child_process` and `node-pty` with
 * `recordingProcess` and `recordingPty` (vi.mock is hoisted per file), and `sse-pty-proxy.js`.
 */
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { vi } from "vitest";
import type { Engine, EngineRunOpts } from "../../shared/types.js";

/** Everything handed to any process: its arguments, what was written to it, and what an ACP server was asked. */
export const sent: string[] = [];

export function recordingProcess(bin: string, args: string[]) {
  sent.push([bin, ...args].join("\n"));
  const proc = new EventEmitter() as EventEmitter & Record<string, unknown>;
  Object.assign(proc, {
    pid: 4_000_000, exitCode: null, signalCode: null, killed: false, stdout: new PassThrough(), stderr: new PassThrough(),
    stdin: new Writable({ write(chunk, _encoding, done) { sent.push(String(chunk)); done(); } }),
    kill: () => true, unref: () => {},
  });
  return proc;
}

export function recordingPty(bin: string, args: string[]) {
  sent.push([bin, ...args].join("\n"));
  return {
    pid: 4_000_001, _exitCode: null, onData: () => ({ dispose() {} }), onExit() {}, kill() {}, resize() {}, on() {},
    write(data: string) { sent.push(data); },
  };
}

export const FAKE_MUSE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "engines", "__tests__", "fixtures", "fake-muse.mjs");

async function claude(): Promise<Engine> {
  const { InteractiveClaudeEngine } = await import("../../engines/claude-interactive.js");
  const { PtyLifecycleManager } = await import("../../engines/pty-lifecycle.js");
  const { HookRegistry } = await import("../../gateway/hook-registry.js");
  return new InteractiveClaudeEngine(new PtyLifecycleManager({ maxLivePtys: 10 }), new HookRegistry(30_000, 5_000, 2_000));
}

async function hermes(): Promise<Engine> {
  const { HermesAcpEngine } = await import("../../engines/hermes-acp.js");
  const { HermesRpc } = await import("../../engines/hermes-jsonrpc.js");
  class Recorded extends HermesAcpEngine {
    protected override spawnProc() {
      const toServer = new PassThrough();
      const fromServer = new PassThrough();
      toServer.on("data", (chunk: Buffer) => {
        for (const line of String(chunk).split("\n").filter((l) => l.trim())) {
          const message = JSON.parse(line) as { id: number; method: string; params?: { prompt?: Array<{ text?: string }> } };
          for (const part of message.params?.prompt ?? []) sent.push(part.text ?? "");
          const result = message.method === "session/new" ? { sessionId: "hermes-1" } : message.method === "session/prompt" ? { stopReason: "end_turn" } : {};
          fromServer.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
        }
      });
      return { rpc: new HermesRpc(toServer, fromServer), isAliveProc: () => true, killProc() {}, onExit() {}, onError() {} };
    }
  }
  return new Recorded();
}

const ENGINES: Record<string, () => Promise<Engine>> = {
  claude,
  codex: async () => new (await import("../../engines/codex.js")).CodexEngine(),
  antigravity: async () => new (await import("../../engines/antigravity-headless.js")).AntigravityHeadlessEngine(),
  grok: async () => new (await import("../../engines/grok.js")).GrokEngine(),
  hermes,
  pi: async () => new (await import("../../engines/pi.js")).PiEngine(),
  opencode: async () => new (await import("../../engines/opencode.js")).OpencodeEngine(),
  musecode: async () => new (await import("../../engines/musecode.js")).MusecodeEngine(),
};

/** A conversation the engine can be asked to resume: fake Muse knows only the ones it started. */
export async function conversationOf(name: string): Promise<string> {
  if (name !== "musecode") return `${name}-conversation`;
  const engine = await ENGINES[name]!() as Engine & { killAll(): void };
  try {
    return (await engine.run({ prompt: "warm up", cwd: process.env.HUNDREDFOLD_HOME!, bin: FAKE_MUSE, sessionId: "warm-up" })).sessionId;
  } finally {
    engine.killAll();
  }
}

export const WIRE_ENGINES = Object.keys(ENGINES);

/** Run `engine` with a turn's options and answer what it sent, once that holds `marker` (the turn's own message). */
export async function wireText(name: string, opts: EngineRunOpts, marker: string): Promise<string> {
  sent.length = 0;
  const engine = await ENGINES[name]!() as Engine & { killAll?: () => void };
  let answered = "";
  // Fake Muse echoes the prompt it was given as its answer; the others are read off the process they start.
  const run = engine.run({ ...opts, ...(name === "musecode" ? { bin: FAKE_MUSE } : {}) });
  void run.then((result) => { answered = result.result; }, () => {});
  try {
    return await vi.waitFor(() => {
      const text = name === "musecode" ? answered : sent.join("\n");
      if (!text.includes(marker)) throw new Error(`${name} has not sent the message yet: ${text.slice(0, 2000)}`);
      return text;
    }, { timeout: 15_000, interval: 25 });
  } finally {
    engine.killAll?.();
  }
}
