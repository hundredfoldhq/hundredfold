import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { localAssetsDir, localCommandTimeoutPlugins } from "./opencode-command-timeout.js";
import type { OpencodeApi } from "./opencode-version.js";

/**
 * The gateway's command policy (`shared/command-policy.ts`), applied to the
 * shell commands of an opencode turn.
 *
 * A Claude session has its commands judged by a PreToolUse hook; opencode has
 * none, so a small plugin shipped in this package
 * (`assets/opencode/command-policy/`) asks the same function about each shell
 * call and stops a refused one. It is listed in the config Hundredfold stages for
 * every session, beside the command-timeout plugin, as a module on 1.x
 * (`plugin`) and as a package on 2.x (`plugins`), locally and on a remote host.
 * It always runs: unlike the timeout there is no setting that turns it off.
 *
 * What it applies is `evaluateCommandPolicy(command)` with no options: the
 * destructive and exfiltration rules. The remote HUNDREDFOLD_HOME containment
 * rules need facts about the session's mount that the plugin does not have, and
 * stay a Claude-only layer (the mount sentinel is their primary guard).
 *
 * The plugin loads the policy from this install's `dist/`, so it is the very
 * code the Claude hook runs. A checkout that was never built has no `dist/`:
 * the plugin is then not listed, with a warning, rather than failing every turn.
 */

/** The compiled policy, relative to the package root that holds `assets/`. */
const POLICY_MODULE = path.join("dist", "src", "shared", "command-policy.js");

/** The plugin's config entry for a binary of `api`, given the package's
 *  `assets/` directory on the host that runs it. */
export function commandPolicyPluginEntry(api: OpencodeApi, assetsDir: string, join: (...parts: string[]) => string): string {
  const dir = join(assetsDir, "opencode", "command-policy");
  return api === 2 ? `file:${join(dir, "v2")}` : `file://${join(dir, "v1.js")}`;
}

let warnedUnbuilt = false;

/** The policy plugin's entry for a local binary: none when this install has no compiled policy for it to load. */
export function localCommandPolicyPlugins(api: OpencodeApi): string[] {
  const assetsDir = localAssetsDir();
  if (!fs.existsSync(path.join(assetsDir, "..", POLICY_MODULE))) {
    if (!warnedUnbuilt) logger.warn("opencode command policy plugin not staged: this install has no dist/ (run the build)");
    warnedUnbuilt = true;
    return [];
  }
  return [commandPolicyPluginEntry(api, assetsDir, path.join)];
}

/** Every plugin Hundredfold stages for a local binary: the command policy, and the timeout ceiling when it is on. */
export function localOpencodePlugins(api: OpencodeApi, commandTimeoutMs: number): string[] {
  return [...localCommandTimeoutPlugins(api, commandTimeoutMs), ...localCommandPolicyPlugins(api)];
}
