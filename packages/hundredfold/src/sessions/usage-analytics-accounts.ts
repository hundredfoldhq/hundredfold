import { DEFAULT_CLAUDE_ACCOUNT } from "../shared/engine-account.js";
import type { ClaudeAccountInfo } from "../shared/engine-limits-accounts.js";
import type { UsageAccount } from "../shared/usage-analytics-wire.js";

/**
 * What an account key stands for, named as Limits names it. A Claude login the current config or roster knows has the
 * name and machine Limits gives it. Every other key, and one the config no longer holds, is read from the key itself:
 * the key outlives the account, so history stays under it, named by its suffix.
 */

const OPENCODE_PREFIX = "opencode/";

/** The machine of a `user@host` destination. */
const hostOf = (destination: string): string => destination.slice(destination.lastIndexOf("@") + 1);

/** The profile key a remote Claude login ends in: eight hex digits after a colon, which a destination's own colons (an IPv6 host) never end in. */
const PROFILE_KEY_SUFFIX = /:([0-9a-f]{8})$/;

/**
 * A Claude key's parts: `claude:<profile key>` is a local profile, `claude@<user>@<host>[:<profile key>]` another
 * machine's login, named as the roster names it, by its destination, with the profile key after it when there is one.
 */
function describeClaudeKey(key: string): UsageAccount {
  const engine = "claude";
  if (key.startsWith(`${DEFAULT_CLAUDE_ACCOUNT}:`)) return { key, engine, name: key.slice(DEFAULT_CLAUDE_ACCOUNT.length + 1) || null, host: null };
  if (!key.startsWith(`${DEFAULT_CLAUDE_ACCOUNT}@`)) return { key, engine, name: null, host: null };
  const rest = key.slice(DEFAULT_CLAUDE_ACCOUNT.length + 1);
  const profile = PROFILE_KEY_SUFFIX.exec(rest)?.[1];
  const destination = profile ? rest.slice(0, -profile.length - 1) : rest;
  return { key, engine, name: destination ? (profile ? `${destination} (${profile})` : destination) : null, host: hostOf(destination) || null };
}

/** A key's parts when the roster does not name it. `engine@<destination>` is another machine's; opencode's provider is its name. */
function describeFromKey(engine: string, key: string): UsageAccount {
  if (engine === "claude") return describeClaudeKey(key);
  const at = key.indexOf("@");
  const base = at < 0 ? key : key.slice(0, at);
  const host = at < 0 ? null : hostOf(key.slice(at + 1)) || null;
  const provider = engine === "opencode" && base.startsWith(OPENCODE_PREFIX) ? base.slice(OPENCODE_PREFIX.length) : "";
  return { key, engine, name: provider || null, host };
}

/** The accounts of `keys`, each named once, in the order given. */
export function describeUsageAccounts(keys: ReadonlyArray<{ engine: string; key: string }>, claudeAccounts: readonly ClaudeAccountInfo[]): UsageAccount[] {
  const known = new Map(claudeAccounts.map((info) => [info.key, info]));
  return keys.map(({ engine, key }) => {
    const info = engine === "claude" ? known.get(key) : undefined;
    if (!info) return describeFromKey(engine, key);
    return {
      key, engine,
      name: key === DEFAULT_CLAUDE_ACCOUNT ? null : info.label,
      host: info.location.kind === "remote" ? info.location.host : null,
    };
  });
}
