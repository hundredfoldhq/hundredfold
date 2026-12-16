import { claudeJsonPathFor, type ClaudeProfile } from "../shared/claude-profile.js";
import { seedTrust } from "../shared/claude-settings.js";
import { logger } from "../shared/logger.js";
import type { EngineRunOpts } from "../shared/types.js";
import { claudeToolNames } from "../sessions/held/tools.js";
import { checkHeldClaudeRequest, type HeldRequestVerdict } from "../sessions/held/claude-check.js";
import { HELD_CLAUDE_ENV, HELD_CLAUDE_FLAGS } from "../sessions/held/flags.js";
import { isHeldMessage } from "../sessions/held/line.js";
import type { HeldTurn } from "../sessions/held/turn.js";

/**
 * Claude Code's side of the hold (sessions/held). Each message starts a new process that resumes the chat and ends
 * with the turn.
 */

/** Refuses a held turn whose options are not what the hold gives an engine, before anything is started. */
export function assertHeldClaudeTurn(opts: EngineRunOpts): asserts opts is EngineRunOpts & { held: HeldTurn } {
  const held = opts.held;
  if (!held || held.engine !== "claude") throw new Error("held: a turn of another engine");
  if (opts.remoteHost || opts.remoteUser || opts.remoteCwd) throw new Error("held: a remote host is refused");
  if (!isHeldMessage(opts.prompt)) throw new Error("held: the message does not start with the gateway's line");
  if (opts.attachments?.length) throw new Error("held: attachments are refused");
  if (opts.platformContextRefresh) throw new Error("held: nothing of the company's is handed to a held session");
  if (!containsRun(opts.cliFlags ?? [], HELD_CLAUDE_FLAGS)) throw new Error("held: the engine was not given the hold's own flags");
}

/** The environment a held process is started with, over the ordinary one. */
export function applyHeldClaudeEnv(env: Record<string, string>): void {
  Object.assign(env, HELD_CLAUDE_ENV);
}

/** The check the proxy makes of each request on its way to the model: exactly the session's tools, by Claude Code's names. */
export function heldRequestCheck(held: HeldTurn): (url: string | undefined, body: Buffer) => HeldRequestVerdict {
  const expected = claudeToolNames(held.tools, held.serverName);
  return (url, body) => checkHeldClaudeRequest(url, body, expected);
}

/** Folder trust for a held session's folder, in the profile the process runs as: without it the dialog sits in front of an unattended terminal. */
export function ensureHeldFolderTrust(profile: ClaudeProfile | undefined, folder: string): void {
  try {
    const file = claudeJsonPathFor(profile ?? null);
    seedTrust(file, folder, { createDir: !profile });
  } catch (err) {
    logger.warn(`Could not seed folder trust for ${folder}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Whether `run` stands in `list` as it is, one flag after the other. */
function containsRun(list: readonly string[], run: readonly string[]): boolean {
  for (let at = 0; at + run.length <= list.length; at += 1) if (run.every((flag, i) => list[at + i] === flag)) return true;
  return false;
}
