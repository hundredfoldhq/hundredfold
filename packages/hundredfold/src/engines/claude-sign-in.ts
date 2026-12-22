import { execFile } from "node:child_process";
import { spawnableCommand } from "../shared/windows-spawn.js";

const STATUS_TIMEOUT_MS = 5_000;

/**
 * Whether Claude Code says it is signed out under `env`. It answers from its own settings, so every way of
 * signing in counts (a subscription, an API key, a key helper, Bedrock). Anything but a plain "no" is not one:
 * a CLI too old for the command, a timeout or output of another shape leaves the launch as it was.
 */
export function claudeSignedOut(bin: string, env?: NodeJS.ProcessEnv): Promise<boolean> {
  const status = spawnableCommand(bin, ["auth", "status"]);
  return new Promise((resolve) => {
    // It exits non-zero when signed out, so the answer is read from its output, never from the error.
    execFile(status.command, status.args, { timeout: STATUS_TIMEOUT_MS, windowsHide: true, ...status.options, ...(env ? { env } : {}) }, (_err, stdout) => {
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
export async function assertClaudeSignedIn(bin: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (!(await claudeSignedOut(bin, env))) return;
  const account = env.CLAUDE_CONFIG_DIR ? ` for the account in ${env.CLAUDE_CONFIG_DIR}` : "";
  throw new Error(`Claude Code is not signed in${account}. On the computer Hundredfold runs on, run \`claude auth login\`, then send your message again.`);
}
