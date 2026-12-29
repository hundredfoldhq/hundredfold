/**
 * Hundredfold's command ceiling for OpenCode 2 (staged by Hundredfold in every session's
 * config; see docs/engines-opencode.md, "Command timeout").
 *
 * OpenCode 2's `shell` tool takes a `timeout` the model chooses: 120 s by
 * default in the foreground, with no upper bound, and `0` turns it off. So a
 * command can run for as long as the model asked, and a hung one keeps the turn
 * waiting with it. This caps the timeout of every foreground command at
 * HUNDREDFOLD_OPENCODE_COMMAND_TIMEOUT_MS (milliseconds; unset or 0: does nothing).
 * A command asking for more, for 0, or for no timeout gets the ceiling; it is
 * stopped there, the model is told, and the turn carries on.
 * Background commands (`background: true`) are left alone: they do not hold
 * the turn, and a dev server is meant to keep running.
 *
 * OpenCode up to 2.0 stops a command at its timeout itself. 2.6 moves it to the
 * background instead, where it has no timeout at all, and resumes the session
 * on its own when it ends, after Hundredfold's turn is over. So a command moved
 * there because its time ran out is stopped here. 2.6 waits at most 10 minutes
 * in the foreground, so that is also the longest a command can get on it.
 *
 * A command running under a work grant is the exception: the grant has limits of
 * its own, and waits its turn before it runs, so one 2.6 moves is left running
 * and the turn waits for it. Not where the gateway caps the wait because the
 * turn could not outlast the move (HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES).
 */
import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

/** What 2.6 adds to the result of a command it moved because its time ran out
 *  (and not one the operator moved by hand). */
const OUT_OF_TIME = /did not finish within its timeout of ([\d.]+) seconds and was moved to the background/;

/** The longest 2.6 waits for a foreground command. */
const LONGEST_FOREGROUND_S = 600;

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

/** Whether a command moved to the background is left to the grant that runs it. */
async function leftToItsGrant(command) {
  if (!process.env.HUNDREDFOLD_GRANTS_GATEWAY || process.env.HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES) return false;
  try {
    const url = process.env.HUNDREDFOLD_OPENCODE_GRANT_MODULE || new URL("../../../../dist/src/work-grants/opencode-grant.js", import.meta.url).href;
    const { isGranted } = await import(url);
    return isGranted(command);
  } catch {
    return false;
  }
}

/** Stop the command's whole process group; false when it could not be signalled. */
async function stop(pid) {
  if (process.platform === "win32") return spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" }).status === 0;
  try { process.kill(-pid, "SIGTERM"); } catch { return false; }
  for (let waited = 0; alive(-pid) && waited < 3000; waited += 100) await sleep(100);
  if (alive(-pid)) try { process.kill(-pid, "SIGKILL"); } catch { /* it ended meanwhile */ }
  return true;
}
export default {
  id: "hundredfold-command-timeout",
  setup: async (ctx) => {
    const ceiling = Number(process.env.HUNDREDFOLD_OPENCODE_COMMAND_TIMEOUT_MS);
    if (!(ceiling > 0)) return;
    await ctx.tool.hook("execute.before", async (event) => {
      const input = event.input;
      if (event.tool !== "shell" || !input || typeof input !== "object" || input.background === true) return;
      const asked = input.timeout;
      input.timeout = typeof asked === "number" && asked > 0 ? Math.min(asked, ceiling) : ceiling;
    });
    await ctx.tool.hook("execute.after", async (event) => {
      const result = event.result;
      const pid = result?.metadata?.pid;
      if (event.tool !== "shell" || event.input?.background === true) return;
      if (result?.metadata?.status !== "running" || !Number.isInteger(pid) || pid <= 1) return;
      const said = (result.content ?? []).map((part) => part.text ?? "").join("\n");
      const late = OUT_OF_TIME.exec(said);
      if (!late || (await leftToItsGrant(event.input?.command)) || !(await stop(pid))) return;
      const seconds = Number(late[1]);
      const file = /^Output is streaming to: (.+)$/m.exec(said)?.[1];
      const text = `Command exceeded timeout of ${seconds * 1000} ms and was stopped. ` +
        (seconds < LONGEST_FOREGROUND_S
          ? "Retry with a larger timeout if the command is expected to take longer."
          : "That is the longest a command can run in the foreground.") +
        (file ? ` Its output is in ${file}` : "");
      event.result = {
        ...result,
        ...(result.output ? { output: { ...result.output, output: text } } : {}),
        content: [{ type: "text", text }],
      };
      // opencode reports the command's end to the session. Give it a moment to do
      // so while this turn is still running, or it starts a turn of its own.
      await sleep(1000);
    });
  },
};
