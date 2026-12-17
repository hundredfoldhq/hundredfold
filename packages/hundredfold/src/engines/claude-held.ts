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

/** What is wrong with a held turn's options, if anything: the first of the hold's conditions that does not stand. */
function heldTurnProblem(opts: EngineRunOpts): string | undefined {
  const conditions: Array<[boolean, string]> = [
    [opts.held?.engine !== "claude", "a turn of another engine"],
    [Boolean(opts.remoteHost || opts.remoteUser || opts.remoteCwd), "a remote host is refused"],
    [!isHeldMessage(opts.prompt), "the message does not start with the gateway's line"],
    [Boolean(opts.attachments?.length), "attachments are refused"],
    [Boolean(opts.platformContextRefresh), "nothing of the company's is handed to a held session"],
    [!containsRun(opts.cliFlags ?? [], HELD_CLAUDE_FLAGS), "the engine was not given the hold's own flags"],
  ];
  return conditions.find(([wrong]) => wrong)?.[1];
}

/** Refuses a held turn whose options are not what the hold gives an engine, before anything is started. */
export function assertHeldClaudeTurn(opts: EngineRunOpts): asserts opts is EngineRunOpts & { held: HeldTurn } {
  const problem = opts.held ? heldTurnProblem(opts) : "a turn of another engine";
  if (problem) throw new Error(`held: ${problem}`);
}

/** The name of the variable a held process carries its token in, which its hooks' relay reads. */
export const HELD_PROCESS_ENV = "HUNDREDFOLD_HELD_PROCESS";

/** The environment a held process is started with, over the ordinary one. */
export function applyHeldClaudeEnv(env: Record<string, string>, processToken?: string): void {
  Object.assign(env, HELD_CLAUDE_ENV);
  if (processToken) env[HELD_PROCESS_ENV] = processToken;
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
