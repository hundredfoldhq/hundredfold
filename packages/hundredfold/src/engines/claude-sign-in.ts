import { execFile } from "node:child_process";
import { ClaudeSignedOutError } from "../shared/login-refusal.js";
import { spawnableCommand } from "../shared/windows-spawn.js";

const STATUS_TIMEOUT_MS = 5_000;

/** Where the question is asked: Claude Code's answer depends on both, so they are the ones the launch would have. */
export interface ClaudeLaunchContext {
  env: NodeJS.ProcessEnv;
  /** The folder's own settings can hold the sign-in (a key helper, Bedrock). */
  cwd: string;
  /** The launch's extra flags. Those that choose its settings choose its sign-in as well. */
  cliFlags?: readonly string[];
}

const SETTINGS_FLAGS = ["--settings", "--setting-sources"];

/** The flags of a launch that decide which settings it reads, with their values. */
function settingsFlags(flags: readonly string[]): string[] {
  return flags.flatMap((flag, i) => {
    if (SETTINGS_FLAGS.includes(flag)) return flags.slice(i, i + 2);
    return SETTINGS_FLAGS.some((name) => flag.startsWith(`${name}=`)) ? [flag] : [];
  });
}

/**
 * Whether Claude Code says it is signed out. It answers from its own settings, so every way of signing in
 * counts (a subscription, an API key, a key helper, Bedrock). Anything but a plain "no" is not one: a CLI too
 * old for the command, a timeout or output of another shape leaves the launch as it was.
 */
export function claudeSignedOut(bin: string, { env, cwd, cliFlags = [] }: ClaudeLaunchContext): Promise<boolean> {
  const status = spawnableCommand(bin, [...settingsFlags(cliFlags), "auth", "status"]);
  return new Promise((resolve) => {
    // It exits non-zero when signed out, so the answer is read from its output, never from the error.
    execFile(status.command, status.args, { timeout: STATUS_TIMEOUT_MS, windowsHide: true, ...status.options, env, cwd }, (_err, stdout) => {
      try {
        resolve((JSON.parse(stdout) as { loggedIn?: unknown } | null)?.loggedIn === false);
      } catch {
        resolve(false);
      }
    });
  });
}

/**
 * Refuse a turn that would open Claude Code signed out. It stops at its own sign-in screen, which fires no
 * hook and has nobody at the keyboard, so the turn would stay "running" and say nothing. The terminal view
 * does not come through here: that is where a person can sign in.
 */
export async function assertClaudeSignedIn(bin: string, launch: ClaudeLaunchContext): Promise<void> {
  if (await claudeSignedOut(bin, launch)) throw new ClaudeSignedOutError(launch.env.CLAUDE_CONFIG_DIR);
}
