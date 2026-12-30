/**
 * Engine-specific session forking logic for the Duplicate feature.
 *
 * - Claude: uses --fork-session flag with --print mode
 * - Codex: copies the JSONL session file with a new UUID
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import * as pty from "node-pty";
import { v4 as uuidv4 } from "uuid";
import { logger } from "../shared/logger.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { findCodexSessionFile } from "../engines/codex-rollout.js";
import type { InteractiveClaudeEngine } from "../engines/claude-interactive.js";
import { HermesRpc } from "../engines/hermes-jsonrpc.js";
import { applyClaudeProfileEnv, claudeConfigDirFor, type ClaudeProfile } from "../shared/claude-profile.js";
import { assertClaudeProfileDirExists } from "../engines/claude-profile-launch.js";
import { buildEngineChildEnv, isScopedSessionEnvName } from "../shared/child-env.js";
import { claudeProjectSlug } from "../engines/claude-transcript-path.js";
import { claudeAutoCompactWindow } from "../shared/claude-auto-compact.js";
import { sessionLaunch } from "../work-grants/session-launch.js";

export interface ForkResult {
  engineSessionId: string;
}

export interface ForkCodexOpts {
  sourceSessionsRoot?: string;
  destinationSessionsRoot?: string;
}

/**
 * Optional interactive context for forking. When provided, the source session's
 * warm PTY is released first, and the fork itself is spawned in a PTY (no `-p`)
 * so the new turn bills as `cc_entrypoint=cli` rather than the Agent-SDK
 * headless pool.
 */
export interface InteractiveForkCtx {
  /** Hundredfold session id of the SOURCE session — used to release its warm PTY before forking. */
  sourceHundredfoldSessionId: string;
  /** The interactive engine — used to release the source PTY. */
  engine: InteractiveClaudeEngine;
  /** claude binary path (defaults to "claude"). */
  bin?: string;
}

export interface ForkClaudeOpts {
  engineSessionId: string;
  cwd: string;
  /** When set, the fork uses interactive (no -p) and releases the source PTY first. */
  interactive?: InteractiveForkCtx;
  claudeProfile?: ClaudeProfile; // the source's named Claude profile: the fork runs, and finds its transcript, there
  /** The source is a department-scoped session: the fork inherits only the scoped allow-list environment. */
  scopedSession?: boolean;
}

/**
 * Fork a Claude Code CLI session using --fork-session.
 * Returns the new engine session ID from the fork.
 *
 * - Headless mode (default): runs `claude --resume <id> --fork-session --print -p ...`
 *   via execFileSync. Bills against the Agent-SDK credit pool.
 * - Interactive mode (when `opts.interactive` is set): releases the source PTY
 *   first, then spawns `claude --resume <id> --fork-session "<prompt>"` in a PTY
 *   (no `-p`) and polls the project's transcript directory for the new jsonl to
 *   discover the new session id. Bills as `cc_entrypoint=cli`.
 */
export async function forkClaudeSession(opts: ForkClaudeOpts, env: NodeJS.ProcessEnv = process.env): Promise<ForkResult> {
  const { engineSessionId, cwd, interactive, claudeProfile = null, scopedSession = false } = opts;
  assertClaudeProfileDirExists(claudeProfile);
  if (interactive) return forkClaudeSessionInteractive(engineSessionId, cwd, interactive, { claudeProfile, scopedSession, baseEnv: env });

  logger.info(`Forking Claude session ${engineSessionId} in ${cwd} (headless)`);

  const childEnv = scopedSession
    ? buildEngineChildEnv(env, { claudeProfile, scopedSession })
    : applyClaudeProfileEnv({ ...env } as Record<string, string>, claudeProfile);
  // A fork is a full copy only under the source's window: without this its first turn can compact it.
  childEnv.CLAUDE_CODE_AUTO_COMPACT_WINDOW = claudeAutoCompactWindow(env);

  const result = execFileSync(resolveBin("claude"), [
    "--resume", engineSessionId,
    "--fork-session",
    "--print",
    "--output-format", "json",
    "-p", "Session duplicated — this is a snapshot of the original conversation.",
  ], {
    cwd,
    encoding: "utf-8",
    timeout: 60_000,
    env: childEnv,
  });

  const lastLine = result.trim().split("\n").pop();
  if (!lastLine) throw new Error("Claude fork returned empty output");
  const parsed = JSON.parse(lastLine) as { session_id?: string };
  if (!parsed.session_id) {
    throw new Error("Claude fork did not return a session_id");
  }

  logger.info(`Claude fork successful: ${engineSessionId} → ${parsed.session_id}`);
  return { engineSessionId: parsed.session_id };
}

/**
 * Interactive-mode fork: release the source PTY, spawn `claude --fork-session`
 * in a PTY (no `-p`), discover the new session id via transcript-dir polling,
 * then kill the spawn. Bills as `cc_entrypoint=cli`.
 */
async function forkClaudeSessionInteractive(
  engineSessionId: string,
  cwd: string,
  ctx: InteractiveForkCtx,
  { claudeProfile, scopedSession, baseEnv }: { claudeProfile: ClaudeProfile; scopedSession: boolean; baseEnv: NodeJS.ProcessEnv },
): Promise<ForkResult> {
  logger.info(`Forking Claude session ${engineSessionId} in ${cwd} (interactive)`);

  // 1. Release the source PTY (best-effort — safe when nothing is warm).
  try {
    ctx.engine.kill(ctx.sourceHundredfoldSessionId, "Interrupted: forking");
  } catch (err) {
    logger.warn(`Interactive fork: failed to release source PTY for ${ctx.sourceHundredfoldSessionId}: ${(err as Error).message}`);
  }

  // Tiny settle delay so the transcript lock from the previous process is gone
  // before we spawn the fork. Async sleep — never block the gateway event loop.
  await sleep(150);

  const projectDir = claudeProjectDir(cwd, claudeProfile);
  // Snapshot the transcripts that exist before the spawn. Comparing file
  // timestamps against Date.now() is unreliable: the filesystem clock can trail
  // it by a few ms, so a transcript written right after the spawn can look older.
  const knownTranscripts = snapshotJsonlNames(projectDir);

  const bin = resolveBin("claude", ctx.bin);
  const args = [
    "--resume", engineSessionId,
    "--fork-session",
    "Session duplicated — this is a snapshot of the original conversation.",
  ];

  // Clean env: drop CLAUDE_CODE_* / CLAUDECODE inherited from gateway, add NO_FLICKER and the auto-compact window.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_")) continue;
    if (scopedSession && !isScopedSessionEnvName(k)) continue;
    if (v !== undefined) env[k] = v;
  }
  env.CLAUDE_CODE_NO_FLICKER = "1";
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = claudeAutoCompactWindow(baseEnv);
  applyClaudeProfileEnv(env, claudeProfile);

  logger.info(`Interactive fork: spawning ${bin} ${args.join(" ")}`);
  const launched = sessionLaunch(bin, args, undefined, env);
  const proc = pty.spawn(launched.bin, launched.args, {
    name: "xterm-256color",
    cols: 120,
    rows: 40,
    cwd,
    env,
  });

  let newSessionId: string | null = null;
  try {
    newSessionId = await findNewJsonl(projectDir, knownTranscripts, 60_000);
  } finally {
    // Always kill the interactive TUI — it doesn't exit on its own after the
    // one-turn fork-prompt is submitted.
    try { proc.kill(); } catch { /* already gone */ }
  }

  if (!newSessionId) {
    throw new Error(`Interactive fork: timed out waiting for new transcript in ${projectDir}`);
  }

  logger.info(`Claude interactive fork successful: ${engineSessionId} → ${newSessionId}`);
  return { engineSessionId: newSessionId };
}

/**
 * Translate a cwd into the Claude project directory key. Claude Code slugifies
 * the cwd by replacing every non-alphanumeric character with "-" (so `~/.hundredfold`
 * → `…--hundredfold`, double-dash; spaces/underscores/unicode become "-" too). Must
 * match `findTranscriptForSession` in claude-interactive.ts — otherwise the
 * fork polls a non-existent directory and times out for any cwd containing a
 * dot (every COO/.hundredfold session).
 */
export function claudeProjectDir(cwd: string, claudeProfile: ClaudeProfile = null): string {
  return path.join(claudeConfigDirFor(claudeProfile), "projects", claudeProjectSlug(cwd));
}

/** Async sleep — yields the event loop instead of busy-spinning. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Names of the `.jsonl` transcripts currently in `projectDir`. Empty only when
 * the directory does not exist; any other read failure (EACCES, EIO, ENOTDIR…)
 * throws. Use this for the pre-spawn snapshot: an empty set that merely hides a
 * read failure would make every existing transcript look new.
 */
export function snapshotJsonlNames(projectDir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(projectDir).filter((name) => name.endsWith(".jsonl")));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw err;
  }
}

/** Like {@link snapshotJsonlNames}, but treats any read failure as an empty listing (for the poll loop). */
function listJsonlNames(projectDir: string): Set<string> {
  try {
    return snapshotJsonlNames(projectDir);
  } catch {
    return new Set();
  }
}

/**
 * Poll a Claude project transcript directory for a non-empty `.jsonl` file that
 * was not in `known` (the listing taken before the spawn). Returns the basename
 * without `.jsonl` (the session id) or `null` on timeout. Async polling with
 * 250ms beats — never blocks the gateway event loop (a chat duplicate would
 * otherwise freeze all WS/HTTP/cron).
 */
export async function findNewJsonl(projectDir: string, known: ReadonlySet<string>, timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const name of listJsonlNames(projectDir)) {
      if (known.has(name)) continue;
      try {
        // Heuristic safety: require the file is non-empty (Claude writes
        // at least the summary/init lines almost immediately).
        if (fs.statSync(path.join(projectDir, name)).size > 0) {
          return name.slice(0, -".jsonl".length);
        }
      } catch { /* vanished between listing and stat; keep polling */ }
    }
    await sleep(250);
  }
  return null;
}

/**
 * Fork a Codex CLI session by copying its JSONL file with a new UUID.
 * Explicit roots support Hundredfold's per-session CODEX_HOME overlays; the legacy
 * global Codex home remains the default and source fallback.
 * Returns the new engine session ID.
 */
export function forkCodexSession(engineSessionId: string, opts: ForkCodexOpts = {}): ForkResult {
  logger.info(`Forking Codex session ${engineSessionId}`);

  const defaultSessionsRoot = path.join(os.homedir(), ".codex", "sessions");
  const sourceSessionsRoot = opts.sourceSessionsRoot ?? defaultSessionsRoot;
  const destinationSessionsRoot = opts.destinationSessionsRoot ?? defaultSessionsRoot;
  const sourceFile = findCodexSessionFile(sourceSessionsRoot, engineSessionId)
    ?? (sourceSessionsRoot !== defaultSessionsRoot
      ? findCodexSessionFile(defaultSessionsRoot, engineSessionId)
      : null);
  if (!sourceFile) {
    throw new Error(`Codex session file not found for ${engineSessionId}`);
  }

  const newUuid = uuidv4();
  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  const ts = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);

  const destDir = path.join(destinationSessionsRoot, year, month, day);
  fs.mkdirSync(destDir, { recursive: true });
  const destFile = path.join(destDir, `rollout-${ts}-${newUuid}.jsonl`);

  // Read source, rewrite session_meta (first line) with new UUID
  const lines = fs.readFileSync(sourceFile, "utf-8").split("\n");
  if (lines.length > 0 && lines[0].trim()) {
    let meta: { payload?: { id?: string }; timestamp?: string };
    try {
      meta = JSON.parse(lines[0]);
    } catch (err) {
      throw new Error(
        `Codex session ${engineSessionId}: first line of ${sourceFile} is not valid JSON — ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (meta.payload?.id) {
      meta.payload.id = newUuid;
      meta.timestamp = now.toISOString();
      lines[0] = JSON.stringify(meta);
    }
  }

  fs.writeFileSync(destFile, lines.join("\n"));
  logger.info(`Codex fork successful: ${engineSessionId} → ${newUuid} (${destFile})`);
  return { engineSessionId: newUuid };
}

/**
 * Fork a Hermes ACP session using Hermes's own `session/fork` primitive.
 *
 * This keeps Hundredfold's duplicate semantics aligned with Hermes itself: the new
 * Hundredfold session points at a distinct Hermes session id whose transcript/history
 * was copied by Hermes's SessionManager, rather than merely copying Hundredfold's
 * registry rows or reusing the source Hermes id.
 */
export async function forkHermesSession(engineSessionId: string, cwd: string): Promise<ForkResult> {
  logger.info(`Forking Hermes session ${engineSessionId} in ${cwd}`);

  const bin = resolveBin("hermes");
  const env = { ...buildEngineChildEnv(process.env), HERMES_YOLO_MODE: "1", HERMES_ACCEPT_HOOKS: "1" };
  const launched = sessionLaunch(bin, ["acp"], undefined, env);
  const child: ChildProcess = spawn(launched.bin, launched.args, {
    stdio: ["pipe", "pipe", "ignore"],
    cwd,
    detached: process.platform !== "win32",
    env,
  });

  const rpc = new HermesRpc(child.stdin!, child.stdout!);
  const failOnExit = new Promise<never>((_, reject) => {
    child.once("error", (err) => reject(new Error(`Hermes ACP fork process error: ${err.message}`)));
    child.once("exit", (code, signal) => reject(new Error(`Hermes ACP fork process exited before completing (code ${code ?? "null"}, signal ${signal ?? "null"})`)));
  });

  try {
    const newId = await withTimeout(
      Promise.race([
        (async () => {
          await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
          const fork = await rpc.request<Record<string, unknown>>("session/fork", {
            sessionId: engineSessionId,
            cwd,
            mcpServers: [],
          });
          const sessionId = fork.sessionId ? String(fork.sessionId) : "";
          if (!sessionId) throw new Error("Hermes fork did not return a sessionId");
          return sessionId;
        })(),
        failOnExit,
      ]),
      60_000,
      "Hermes fork timed out",
    );
    logger.info(`Hermes fork successful: ${engineSessionId} → ${newId}`);
    return { engineSessionId: newId };
  } finally {
    rpc.rejectAll(new Error("Hermes ACP fork process closed"));
    try {
      if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Fork an engine session based on engine type.
 *
 * For Claude, `opts.interactive` routes the fork through a PTY
 * (no `-p`) so it bills as `cc_entrypoint=cli`. Codex and Hermes ignore it.
 */
export async function forkEngineSession(
  engine: string,
  engineSessionId: string,
  cwd: string,
  opts: { interactive?: InteractiveForkCtx; codex?: ForkCodexOpts; claudeProfile?: ClaudeProfile; scopedSession?: boolean } = {},
): Promise<ForkResult> {
  switch (engine) {
    case "claude":
      return forkClaudeSession({ engineSessionId, cwd, interactive: opts.interactive, claudeProfile: opts.claudeProfile, scopedSession: opts.scopedSession });
    case "codex":
      return forkCodexSession(engineSessionId, opts.codex);
    case "hermes":
      return forkHermesSession(engineSessionId, cwd);
    default:
      throw new Error(`Unsupported engine for fork: ${engine}`);
  }
}

// --- Helpers ---
