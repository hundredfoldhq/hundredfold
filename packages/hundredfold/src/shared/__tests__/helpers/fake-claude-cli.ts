/**
 * A stand-in `claude` binary for the tests that read the CLI: a small Node
 * script with a shebang, written into a temp dir. It answers the stream-json
 * `control_request` lines and `-p "/usage"` the way the real CLI does, from a
 * scenario file the test rewrites between calls, and records every launch
 * (argv, cwd, the config dir and OAuth variable it was given) to a ledger so a
 * test can check how it was started. POSIX only: Windows cannot run a shebang.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FakeClaudeScenario {
  /** Misbehaviour instead of an answer. `hang` never answers and stays up; `stubborn` also ignores SIGTERM. */
  behaviour?: "normal" | "exit1" | "hang" | "stubborn" | "garbage";
  /** The success payload for each control subtype. */
  control?: Record<string, unknown>;
  /** Per `CLAUDE_CONFIG_DIR`: replaces `control` for a launch under that config dir. */
  controlByConfigDir?: Record<string, Record<string, unknown>>;
  /** Subtypes answered `unsupported_request`, like a release that predates them. */
  unsupported?: string[];
  /** Subtypes answered with an error. */
  failing?: string[];
  /** What `claude auth status` prints. Unset: exits 1. */
  authStatus?: Record<string, unknown>;
  /** What `-p "/usage" --output-format json` puts in `result`. Unset: exits 1. */
  usageText?: string;
  /** Replaces the whole JSON `-p "/usage"` prints (a model turn, junk). */
  usageRaw?: string;
  /** Milliseconds before a control request is answered, as it was when the launch read its scenario. */
  answerDelayMs?: number;
}

export interface FakeClaudeLaunch {
  argv: string[];
  cwd: string;
  configDir: string | null;
  oauthEnv: string | null;
  /** The names of the ANTHROPIC_* variables it was given. */
  anthropicEnv: string[];
  pid: number;
  /** The `control_request` line the CLI was sent on stdin, when it was sent one. */
  request?: Record<string, unknown>;
}

export interface FakeClaude {
  bin: string;
  dir: string;
  set: (scenario: FakeClaudeScenario) => void;
  launches: () => FakeClaudeLaunch[];
  reset: () => void;
}

const SCRIPT = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const scenario = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
const argv = process.argv.slice(2);
const launch = {
  argv, cwd: process.cwd(), pid: process.pid,
  configDir: process.env.CLAUDE_CONFIG_DIR === undefined ? null : process.env.CLAUDE_CONFIG_DIR,
  oauthEnv: process.env.CLAUDE_CODE_OAUTH_TOKEN === undefined ? null : process.env.CLAUDE_CODE_OAUTH_TOKEN,
  anthropicEnv: Object.keys(process.env).filter((name) => name.startsWith("ANTHROPIC_")),
};
const record = (extra) => fs.appendFileSync(path.join(dir, "ledger.jsonl"), JSON.stringify({ ...launch, ...extra }) + "\n");
const behaviour = scenario.behaviour || "normal";

if (behaviour === "exit1") { record({}); process.exit(1); }
if (behaviour === "stubborn") process.on("SIGTERM", () => {});

if (argv[0] === "auth" && argv[1] === "status") {
  record({});
  if (scenario.authStatus === undefined) process.exit(1);
  process.stdout.write(JSON.stringify(scenario.authStatus));
  process.exit(0);
}

if (argv.includes("/usage")) {
  record({});
  if (scenario.usageRaw !== undefined) { process.stdout.write(scenario.usageRaw); process.exit(0); }
  if (scenario.usageText === undefined) process.exit(1);
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, local_command: "usage", num_turns: 0, total_cost_usd: 0, result: scenario.usageText }));
  process.exit(0);
}

let buffered = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffered += chunk;
  let newline;
  while ((newline = buffered.indexOf("\n")) >= 0) {
    const line = buffered.slice(0, newline);
    buffered = buffered.slice(newline + 1);
    if (line.trim()) answer(JSON.parse(line));
  }
});
process.stdin.on("end", () => { if (behaviour === "normal") setTimeout(() => process.exit(0), 10); });
if (behaviour === "hang" || behaviour === "stubborn") setInterval(() => {}, 1000);

function reply(requestId, body) {
  process.stdout.write(JSON.stringify({ type: "system", subtype: "init" }) + "\n");
  process.stdout.write(JSON.stringify({ type: "control_response", response: { request_id: "someone-else", subtype: "success", response: {} } }) + "\n");
  process.stdout.write(JSON.stringify({ type: "control_response", response: { request_id: requestId, ...body } }) + "\n");
}

function answer(message) {
  const subtype = message.request && message.request.subtype;
  record({ request: message });
  if (behaviour === "hang" || behaviour === "stubborn") return;
  if (behaviour === "garbage") { process.stdout.write("not json\n{\"type\":\"control_response\"}\n"); process.exit(0); }
  const id = message.request_id;
  if ((scenario.unsupported || []).includes(subtype)) return reply(id, { subtype: "error", error: "Unsupported control request subtype: " + subtype, error_code: "unsupported_request" });
  if ((scenario.failing || []).includes(subtype)) return reply(id, { subtype: "error", error: "boom" });
  const byDir = scenario.controlByConfigDir && launch.configDir !== null ? scenario.controlByConfigDir[launch.configDir] : undefined;
  const table = byDir || scenario.control || {};
  if (!(subtype in table)) return reply(id, { subtype: "error", error: "Unsupported control request subtype: " + subtype, error_code: "unsupported_request" });
  const delay = Number(scenario.answerDelayMs) || 0;
  if (delay > 0) return void setTimeout(() => reply(id, { subtype: "success", response: table[subtype] }), delay);
  reply(id, { subtype: "success", response: table[subtype] });
}
`;

export function installFakeClaude(scenario: FakeClaudeScenario = {}): FakeClaude {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-fake-claude-"));
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, `#!${process.execPath}\n${SCRIPT}`, { mode: 0o755 });
  const ledger = path.join(dir, "ledger.jsonl");
  const set = (next: FakeClaudeScenario): void => {
    fs.writeFileSync(path.join(dir, "scenario.json"), JSON.stringify(next));
  };
  set(scenario);
  return {
    bin,
    dir,
    set,
    launches: () => (fs.existsSync(ledger)
      ? fs.readFileSync(ledger, "utf-8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeClaudeLaunch)
      : []),
    reset: () => fs.rmSync(ledger, { force: true }),
  };
}

export function removeFakeClaude(fake: FakeClaude): void {
  fs.rmSync(fake.dir, { recursive: true, force: true });
}

/** Whether a process is still running. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
