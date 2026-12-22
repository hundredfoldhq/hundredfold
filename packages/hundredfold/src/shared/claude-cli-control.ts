/**
 * One-shot control requests to the Claude Code CLI.
 *
 * The gateway never calls Anthropic with the Claude login itself: anything it
 * wants to know about the account (the model catalogue, the plan usage) it asks
 * the CLI, which holds the login, refreshes it and talks to Anthropic as the
 * product it is. `claude -p --input-format stream-json --output-format
 * stream-json` answers a `control_request` line on stdin with a
 * `control_response` line on stdout without starting a model turn, so a read
 * costs nothing and this module never touches a credential.
 *
 * Nothing here throws: every failure (no binary, a refusal, a hang, garbage
 * output) comes back as `{ ok: false, reason }` and the caller degrades.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildEngineChildEnv } from "./child-env.js";
import { claudeProfileDirExists, type ClaudeProfile } from "./claude-profile.js";
import { killProcessTree, spawnableCommand } from "./windows-spawn.js";

export const CLAUDE_CONTROL_TIMEOUT_MS = 15_000;
const KILL_GRACE_MS = 1_000;
/** The initialize reply lists every slash command and agent, so it is large, but never this large. */
const MAX_STDOUT_BYTES = 16 * 1024 * 1024;

export type ClaudeControlFailure =
  /** No binary, or a named profile whose directory does not exist (the CLI would create it). */
  | "unavailable"
  /** The CLI answered that it does not know this request: an older release. */
  | "unsupported"
  /** The CLI answered with an error. */
  | "error"
  | "timeout"
  /** The CLI exited, or sent more than {@link MAX_STDOUT_BYTES}, before answering. */
  | "exited";

export type ClaudeControlResult =
  | { ok: true; response: Record<string, unknown> }
  | { ok: false; reason: ClaudeControlFailure };

export interface ClaudeControlOptions {
  bin: string;
  /** The `request.subtype`: `initialize`, `get_usage`. */
  subtype: string;
  /** A named profile's account: the child runs under its `CLAUDE_CONFIG_DIR` and reads that login. Null or absent: the default account. */
  profile?: ClaudeProfile;
  /** The environment the child's is built from. Defaults to the gateway's. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/**
 * What keeps a read from doing the operator's work for them: no MCP server is started and no hook runs, whatever the
 * config dir under it holds (an unattended read that ran a SessionStart hook, or booted a stdio server, every minute
 * would be a side effect nobody asked for).
 */
const QUIET_ARGS: readonly string[] = ["--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true })];

/** The arguments of the one-shot session. `--no-session-persistence` keeps the read from leaving a transcript behind. */
export const CLAUDE_CONTROL_ARGS: readonly string[] = [
  "-p",
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
  "--no-session-persistence",
  ...QUIET_ARGS,
];

/** `claude -p "/usage"`, for a release that does not know the `get_usage` request: a local command, no turn. */
export const CLAUDE_USAGE_TEXT_ARGS: readonly string[] = ["-p", "/usage", "--output-format", "json", "--no-session-persistence", ...QUIET_ARGS];

/** Variables that make the CLI run as something other than the stored login: sessions strip them too (engines/claude-interactive.ts). */
export const CLAUDE_ALTERNATE_AUTH_ENV: readonly string[] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"];

/** The child's environment: the gateway's, with a named profile's own config dir, and without the variables that would
 *  make the CLI report on some other account than the login the read is about. A profile's read also scrubs the
 *  inherited `CLAUDE_CODE_*` (an OAuth token among them), which is the default account's and would read as every account's. */
export function claudeControlEnv(profile: ClaudeProfile | undefined, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const denyExact = CLAUDE_ALTERNATE_AUTH_ENV;
  return profile
    ? buildEngineChildEnv(base, { scrubClaudeCode: true, claudeProfile: profile, denyExact })
    : buildEngineChildEnv(base, { denyExact });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `control_response` for `requestId` in one stdout line, or undefined for any other line. */
export function controlResponseIn(line: string, requestId: string): ClaudeControlResult | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed.type !== "control_response" || !isRecord(parsed.response)) return undefined;
  const envelope = parsed.response;
  if (envelope.request_id !== requestId) return undefined;
  if (envelope.subtype === "success") {
    return isRecord(envelope.response) ? { ok: true, response: envelope.response } : { ok: false, reason: "error" };
  }
  return { ok: false, reason: envelope.error_code === "unsupported_request" ? "unsupported" : "error" };
}

/** The one-line request a control read writes to the CLI's stdin. */
export function claudeControlRequestLine(requestId: string, subtype: string): string {
  return `${JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype } })}\n`;
}

/** The answer to `requestId` in the whole of a finished run's stdout (a run over ssh), or undefined when it holds none. */
export function controlResponseInOutput(stdout: string, requestId: string): ClaudeControlResult | undefined {
  for (const line of stdout.split("\n")) {
    const found = controlResponseIn(line, requestId);
    if (found) return found;
  }
  return undefined;
}

/** Collects a child's stdout into lines, calling `onLine` for each; false from it stops the reading. Over the cap, `onOverflow`. */
function lineReader(onLine: (line: string) => boolean, onOverflow: () => void): (chunk: Buffer) => void {
  let buffered = "";
  let received = 0;
  let stopped = false;
  return (chunk) => {
    if (stopped) return;
    received += chunk.length;
    if (received > MAX_STDOUT_BYTES) {
      stopped = true;
      onOverflow();
      return;
    }
    buffered += chunk.toString("utf-8");
    let newline: number;
    while (!stopped && (newline = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (!onLine(line)) stopped = true;
    }
  };
}

/** Close the child's stdin and stop it: SIGTERM now, SIGKILL after the grace. Returns the SIGKILL timer. */
function stopChild(child: ChildProcess): NodeJS.Timeout {
  try { child.stdin?.end(); } catch { /* already closed */ }
  killProcessTree(child);
  return setTimeout(() => {
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
  }, KILL_GRACE_MS);
}

/**
 * Send the request on the child's stdin and wait for its answer, then stop the
 * child. Resolves once the child is gone (or the grace after stopping it has run
 * out), so no process outlives the read.
 */
function exchange(child: ChildProcess, requestId: string, subtype: string, timeoutMs: number): Promise<ClaudeControlResult> {
  return new Promise((resolve) => {
    let result: ClaudeControlResult | undefined;
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = (): void => {
      timers.forEach(clearTimeout);
      resolve(result ?? { ok: false, reason: "exited" });
    };
    const settle = (value: ClaudeControlResult): void => {
      if (settled) return;
      settled = true;
      result = value;
      timers.push(stopChild(child));
      // The child normally closes within the grace; this is the last word if it never does.
      timers.push(setTimeout(finish, KILL_GRACE_MS * 3));
    };
    timers.push(setTimeout(() => settle({ ok: false, reason: "timeout" }), timeoutMs));

    child.on("error", () => {
      settled = true;
      result = { ok: false, reason: "unavailable" };
      finish();
    });
    child.on("close", finish);
    // stderr is drained and dropped: it can carry account detail and the read has no use for it.
    child.stderr?.on("data", () => undefined);
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on("error", () => undefined);
    child.stdout?.on("data", lineReader(
      (line) => {
        const found = controlResponseIn(line, requestId);
        if (found) settle(found);
        return !found;
      },
      () => settle({ ok: false, reason: "exited" }),
    ));
    child.stdin?.write(claudeControlRequestLine(requestId, subtype));
  });
}

function startChild(bin: string, cwd: string, env: Record<string, string>): ChildProcess | undefined {
  const plan = spawnableCommand(bin, [...CLAUDE_CONTROL_ARGS]);
  try {
    return spawn(plan.command, plan.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...plan.options });
  } catch {
    return undefined;
  }
}

export async function claudeControlRequest(options: ClaudeControlOptions): Promise<ClaudeControlResult> {
  const profile = options.profile ?? null;
  // The CLI creates its config dir when it is missing, and the gateway never creates a named profile's.
  if (profile && !claudeProfileDirExists(profile)) return { ok: false, reason: "unavailable" };

  let cwd: string;
  try {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-claude-control-"));
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  try {
    const child = startChild(options.bin, cwd, claudeControlEnv(profile, options.env));
    if (!child) return { ok: false, reason: "unavailable" };
    return await exchange(child, randomUUID(), options.subtype, options.timeoutMs ?? CLAUDE_CONTROL_TIMEOUT_MS);
  } finally {
    fs.rm(cwd, { recursive: true, force: true }, () => undefined);
  }
}
