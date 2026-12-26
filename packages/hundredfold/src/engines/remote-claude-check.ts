import path from "node:path";
import { claudeHookSupport, type ClaudeHookSupport } from "../shared/claude-hook-support.js";
import { claudeMdExcludesProblem } from "../shared/claude-md-excludes.js";
import { shq, sshRun, type RemoteFacts } from "./remote-stage.js";

type ClaudeOnHost = Pick<RemoteFacts, "claudeBin" | "nodeBin">;

/** What `claude --version` printed on each host, by host and binary, for a build that knows all that is asked of it here. */
const upToDate = new Map<string, string>();

const supportsAll = (versionOutput: string): boolean => {
  const hooks = claudeHookSupport(versionOutput);
  return hooks.toolFailureHook === true && hooks.toolBatchHook === true && !claudeMdExcludesProblem("", versionOutput);
};

/**
 * What the host's `claude --version` prints, "" when there is none or it did not answer. Outside the per-host
 * lock. Only a build that lacks nothing is remembered: one that is too old, or did not answer, is asked again
 * at the next spawn, so an upgraded host, or one that was slow once, does not wait for a gateway restart.
 * Asked with the host's node on PATH, as the session itself runs: `claude` may be a script that needs it.
 */
async function claudeVersionOn(destination: string, { claudeBin, nodeBin }: ClaudeOnHost): Promise<string> {
  if (!claudeBin) return "";
  const key = `${destination}\0${claudeBin}`;
  const known = upToDate.get(key);
  if (known !== undefined) return known;
  const res = await sshRun(destination, [`env PATH=${shq(path.posix.dirname(nodeBin))}:"$PATH" ${shq(claudeBin)} --version`]);
  const output = res.code === 0 ? res.stdout : "";
  if (supportsAll(output)) upToDate.set(key, output);
  return output;
}

/**
 * Refuse a scoped spawn on a host whose Claude Code cannot be told to skip the
 * instructions above its stage directory (`claudeMdExcludes`).
 */
export async function assertRemoteClaudeSkipsAncestors(destination: string, facts: ClaudeOnHost): Promise<void> {
  const problem = claudeMdExcludesProblem(`${facts.claudeBin ?? "(none found)"} on ${destination}`, await claudeVersionOn(destination, facts));
  if (problem) throw new Error(`Refusing to spawn a department-scoped remote session: ${problem}`);
}

/** Which of the later hook events the host's Claude Code knows. */
export async function remoteClaudeHookSupport(destination: string, facts: ClaudeOnHost): Promise<ClaudeHookSupport> {
  return claudeHookSupport(await claudeVersionOn(destination, facts));
}

export function clearRemoteClaudeCheckCache(): void {
  upToDate.clear();
}
