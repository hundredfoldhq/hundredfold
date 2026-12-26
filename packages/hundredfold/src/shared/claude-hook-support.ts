import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { compareSemver } from "./version.js";

/**
 * Which of the later hook events a Claude Code install knows. A tool that fails (a Bash that exits
 * non-zero, say) fires `PostToolUseFailure` and no `PostToolUse`, and one a hook or a permission rule
 * refuses fires neither: only `PostToolBatch`, after every call of the message has been resolved, says
 * it is over. The engine needs both to see a tracked call end. Neither may be registered on a build
 * that does not know it: Claude Code 2.1.330 answers an unknown hook event in `--settings` with an
 * interactive "Settings Warning" dialog (Continue / Exit) before it starts, and an unattended PTY
 * would sit in front of it forever.
 *
 * Judged, like the `claudeMdExcludes` check, by what `claude --version` reports, so a shim or
 * wrapper answers for the build it runs.
 */

/** The oldest Claude Code verified to know the event: its changelog documents the event's input from this version. An older build may know it too, but is not assumed to. */
export const TOOL_FAILURE_HOOK_MIN_VERSION = "2.1.119";
/** The oldest Claude Code whose changelog names `PostToolBatch`. */
export const TOOL_BATCH_HOOK_MIN_VERSION = "2.1.328";

export interface ClaudeHookSupport {
  toolFailureHook?: true;
  toolBatchHook?: true;
}

/** What the build `versionOutput` names, what `claude --version` printed ("2.1.330 (Claude Code)"), knows. */
export function claudeHookSupport(versionOutput: string): ClaudeHookSupport {
  const version = /\d+\.\d+\.\d+/.exec(versionOutput)?.[0];
  if (version === undefined) return {};
  return {
    ...(compareSemver(version, TOOL_FAILURE_HOOK_MIN_VERSION) >= 0 ? { toolFailureHook: true } : {}),
    ...(compareSemver(version, TOOL_BATCH_HOOK_MIN_VERSION) >= 0 ? { toolBatchHook: true } : {}),
  };
}

/**
 * Binaries that passed, by path, size and modification time, so an upgrade is noticed. Only a pass (the
 * failure hook at least) is kept, as in claude-md-excludes.ts: a refusal is asked again, so a run that
 * merely failed or timed out under load is not held against every later session. Behind a version manager's
 * unchanging shim, an upgrade from a build that passed is not seen until the gateway restarts: it goes without
 * the newer event until then. A bare name that does not resolve to a file is never kept either.
 */
const passed = new Map<string, ClaudeHookSupport>();

/** The local check: run `bin --version`, remembering a pass. Nothing when it cannot be run or reports an older build. */
export function localClaudeHookSupport(bin: string): ClaudeHookSupport {
  let key: string | undefined;
  try {
    const real = fs.realpathSync(bin);
    const stat = fs.statSync(real);
    key = `${real}\0${stat.size}\0${stat.mtimeMs}`;
  } catch {
    // Not a path we can see (a bare name, say): asked every time, never cached.
  }
  const known = key === undefined ? undefined : passed.get(key);
  if (known) return known;
  let output = "";
  try {
    output = execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    output = "";
  }
  const support = claudeHookSupport(output);
  if (support.toolFailureHook && key !== undefined) passed.set(key, support);
  return support;
}

export function clearClaudeHookSupportCacheForTests(): void {
  passed.clear();
}
