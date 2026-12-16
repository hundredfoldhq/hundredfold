import path from "node:path";
import { DEFAULT_CLAUDE_ACCOUNT } from "../shared/engine-account.js";
import type { ClaudeAccountInfo } from "../shared/engine-limits-accounts.js";
import type { UsageAccount } from "../shared/usage-analytics-wire.js";

/**
 * What an account key stands for. `host` is the ssh destination of a login on another machine, whatever its engine, and
 * `name` is what tells the logins of one machine apart: the name config gives the account, an opencode login's provider,
 * a Claude login's profile directory. A login the current config and roster know is named as Limits names it. Every
 * other key, and one the config no longer holds, is read from the key itself: the key outlives the account, so history
 * stays under it. No two accounts of an engine share a name and a host: the key's suffix names those that would.
 */

const OPENCODE_PREFIX = "opencode/";

/** The profile key a remote Claude login ends in: eight hex digits after a colon, which a destination's own colons (an IPv6 host) never end in. */
const PROFILE_KEY_SUFFIX = /:([0-9a-f]{8})$/;

/** The destination of a key on another machine, `engine@<destination>`; null for the gateway's own. */
function destinationOf(engine: string, key: string): string | null {
  const at = key.indexOf("@");
  if (at < 0) return null;
  const destination = engine === "claude" ? key.slice(at + 1).replace(PROFILE_KEY_SUFFIX, "") : key.slice(at + 1);
  return destination || null;
}

/** A key's parts when the roster does not name it. Claude's profile directory is not in its key, so a Claude login has no name. */
function describeFromKey(engine: string, key: string): UsageAccount {
  const host = destinationOf(engine, key);
  if (engine === "claude" && key.startsWith(`${DEFAULT_CLAUDE_ACCOUNT}:`)) return { key, engine, name: suffixOf(engine, key), host: null };
  const base = host === null ? key : key.slice(0, key.indexOf("@"));
  const provider = engine === "opencode" && base.startsWith(OPENCODE_PREFIX) ? base.slice(OPENCODE_PREFIX.length) : "";
  return { key, engine, name: provider || null, host };
}

/** The part of a key that tells it from the others of its machine: a Claude login's profile key, otherwise the key itself. */
function suffixOf(engine: string, key: string): string {
  if (engine === "claude") {
    const local = key.startsWith(`${DEFAULT_CLAUDE_ACCOUNT}:`) ? key.slice(DEFAULT_CLAUDE_ACCOUNT.length + 1) : "";
    return local || PROFILE_KEY_SUFFIX.exec(key)?.[1] || key;
  }
  return key;
}

/** A login the roster knows, named as Limits names it, less the destination Limits puts in front of a remote one's directory. */
function describeKnown(info: ClaudeAccountInfo): UsageAccount {
  const { key } = info;
  if (key === DEFAULT_CLAUDE_ACCOUNT) return { key, engine: "claude", name: null, host: null };
  if (info.location.kind !== "remote") return { key, engine: "claude", name: info.label, host: null };
  const destination = info.remote?.destination ?? info.location.host;
  const directory = info.remote?.configDir ? path.posix.basename(info.remote.configDir) : null;
  // Without a name in config, Limits calls a remote login by its destination, and the directory it runs in after it.
  const derived = info.label === destination || (directory !== null && info.label === `${destination} (${directory})`);
  return { key, engine: "claude", name: derived ? directory : info.label, host: destination };
}

/** Gives each account that shares its name and machine with another of its engine the suffix of its key for a name. */
function tellApart(accounts: UsageAccount[]): UsageAccount[] {
  const slot = (a: UsageAccount): string => JSON.stringify([a.engine, a.name, a.host]);
  const count = (list: UsageAccount[]) => list.reduce((counts, a) => counts.set(slot(a), (counts.get(slot(a)) ?? 0) + 1), new Map<string, number>());
  const shared = count(accounts);
  const suffixed = accounts.map((a) => (shared.get(slot(a))! > 1 && suffixOf(a.engine, a.key) !== a.key ? { ...a, name: suffixOf(a.engine, a.key) } : a));
  // A suffix can itself be taken, by a name config gave: such an account is named by its whole key.
  const left = count(suffixed);
  return suffixed.map((a) => (left.get(slot(a))! > 1 ? { ...a, name: a.key } : a));
}

/** The accounts of `keys`, each named once, in the order given. */
export function describeUsageAccounts(keys: ReadonlyArray<{ engine: string; key: string }>, claudeAccounts: readonly ClaudeAccountInfo[]): UsageAccount[] {
  const known = new Map(claudeAccounts.map((info) => [info.key, info]));
  return tellApart(keys.map(({ engine, key }) => {
    const info = engine === "claude" ? known.get(key) : undefined;
    return info ? describeKnown(info) : describeFromKey(engine, key);
  }));
}
