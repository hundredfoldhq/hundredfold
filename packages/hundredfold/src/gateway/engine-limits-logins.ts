import os from "node:os";
import type { ClaudeAccountInfo } from "../shared/engine-limits-accounts.js";
import type { EngineLogin } from "../shared/engine-logins.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";

/** One machine whose logins are read on their own: the gateway's, or one remote destination. */
export interface LoginScope {
  id: string;
  /** What the machine is called while its rows are not in yet. */
  host: string;
  remote: boolean;
  /** The remote machine's ssh destination. */
  destination?: string;
  employees: Employee[];
  claudeAccounts: ClaudeAccountInfo[];
}

interface Roster {
  config: HundredfoldConfig;
  engines: readonly string[];
  employees: readonly Employee[];
  claudeAccounts: readonly ClaudeAccountInfo[];
  /** An engine asked for by name that is not installed here; its read lists more, so it is kept apart. */
  unlisted?: string;
}

function localHost(): string {
  try {
    return os.hostname();
  } catch {
    return "the gateway host";
  }
}

/**
 * The gateway's own logins first, then each remote destination that an account or an employee is on. A scope's
 * id names the engines asked about too, so a request for one more engine is not answered from a read without it.
 */
export function loginScopes({ config, engines, employees, claudeAccounts, unlisted }: Roster): LoginScope[] {
  const asked = `${engines.join(",")}${unlisted ? ` +${unlisted}` : ""}`;
  const local: LoginScope = {
    id: `gateway ${asked}`, host: localHost(), remote: false,
    employees: employees.filter((employee) => !isRemoteTarget(employee)),
    claudeAccounts: claudeAccounts.filter((account) => !account.remote),
  };
  const remote = new Map<string, LoginScope>();
  const scope = (destination: string, host: string): LoginScope => {
    const found = remote.get(destination) ?? { id: `ssh:${destination} ${asked}`, host, remote: true, destination, employees: [], claudeAccounts: [] };
    remote.set(destination, found);
    return found;
  };
  for (const account of claudeAccounts) {
    if (account.remote && account.location.kind === "remote") scope(account.remote.destination, account.location.host).claudeAccounts.push(account);
  }
  for (const employee of employees) {
    if (!isRemoteTarget(employee)) continue;
    const engine = employee.engine ?? config.engines.default;
    if (engines.includes(engine)) scope(sshDestination(employee), employee.remoteHost).employees.push(employee);
  }
  return [local, ...remote.values()];
}

/** The machine a login key is on: a Claude account's own, an `…@<destination>` key's host, or the gateway. */
export function scopeOfLogin(scopes: readonly LoginScope[], key: string): LoginScope | undefined {
  return scopes.find((scope) => scope.claudeAccounts.some((account) => account.key === key))
    ?? scopes.find((scope) => scope.destination !== undefined && key.endsWith(`@${scope.destination}`))
    ?? scopes.find((scope) => !scope.remote);
}

/** Rows in the engines' order; Claude's in its accounts' order; otherwise the gateway's before the hosts'. */
export function orderLogins(rows: EngineLogin[], engines: readonly string[], claudeAccounts: readonly ClaudeAccountInfo[]): EngineLogin[] {
  const account = new Map(claudeAccounts.map((info, index) => [info.key, index]));
  return rows
    .filter((row) => engines.includes(row.engine))
    .sort((a, b) => engines.indexOf(a.engine) - engines.indexOf(b.engine) || (account.get(a.key) ?? 0) - (account.get(b.key) ?? 0));
}
