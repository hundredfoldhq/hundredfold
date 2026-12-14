import { fallbackGroupOf, fallbackLinkOf } from "./fallback-chain-wire.js";
import type { Employee, EngineLimitsResponse, HundredfoldConfig } from "./types.js";

/** The engines something runs on: the default, an employee's own engine or
 *  Claude profile, and any fallback chain written by the config or the employee. */
export function usedEngineNames(config: HundredfoldConfig, employees: Iterable<Employee> = []): Set<string> {
  const names = new Set<string>();
  addName(names, config.engines.default);
  for (const [name, section] of engineSections(config)) {
    if (name === "default") continue;
    addLinks(names, section.fallback);
    addAccountLinks(names, section.accounts);
  }
  for (const employee of employees) {
    addName(names, employee.engine);
    // A named profile can only be read through claude, whatever the engine line
    // says: the profile directory is a Claude Code login.
    if (employee.claudeConfigDir || employee.remoteClaudeConfigDir) addName(names, "claude");
    addLinks(names, employee.fallback);
  }
  return names;
}

/** The engines one fallback chain names, its groups' members included. */
export function fallbackEngines(entries: unknown): Set<string> {
  const names = new Set<string>();
  addLinks(names, entries);
  return names;
}

/**
 * What "configured" means for the Limits surface, stated once: the engines in
 * use, and every engine with a block under `engines`. An engine the registry
 * merely supports is not configured, so the screen never offers a card for it.
 */
export function configuredEngineNames(config: HundredfoldConfig, employees: Iterable<Employee> = []): Set<string> {
  const names = usedEngineNames(config, employees);
  for (const [name] of engineSections(config)) if (name !== "default") addName(names, name);
  return names;
}

/** What was found of each engine on the machines this instance runs on. */
export interface EngineEvidence {
  /** Installed on the gateway or on a remote host employees run on. */
  installed: ReadonlySet<string>;
  logins?: readonly { engine: string; signedIn?: boolean }[];
  readings?: EngineLimitsResponse["engines"];
}

/**
 * The configured engines worth showing and warning about: installed somewhere,
 * and either in use or signed in. A config block alone does not make an engine
 * either of those.
 */
export function shownEngineNames(config: HundredfoldConfig, employees: Iterable<Employee>, evidence: EngineEvidence): Set<string> {
  const roster = [...employees];
  const used = usedEngineNames(config, roster);
  // A quota reading shows a sign-in too: only a signed-in CLI reports one. Not opencode's, which can be an estimate
  // from Hundredfold's own ledger that exists with no credential at all; its logins are read directly.
  const signedIn = (name: string) => evidence.logins?.some((login) => login.engine === name && login.signedIn)
    || (name !== "opencode" && ["live", "snapshot"].includes(evidence.readings?.[name]?.status ?? ""));
  return new Set([...configuredEngineNames(config, roster)].filter((name) => evidence.installed.has(name) && (used.has(name) || signedIn(name))));
}

const REMOTE_ONLY_REASON = "Not installed on the gateway. It runs on a remote host, where no quota reading is taken for it.";

/** The Limits response with only the shown engines, their logins and their
 *  accounts. `?engine=<name>` bypasses this: asking for one engine by name is an
 *  explicit request, not the dashboard's set. */
export function scopeEngineLimitsToConfigured(
  response: EngineLimitsResponse,
  config: HundredfoldConfig,
  employees: Iterable<Employee>,
  installed: ReadonlySet<string>,
): EngineLimitsResponse {
  // A declared opencode account whose key is set is signed in, though opencode stores nothing for it.
  const keyed = response.accounts?.opencode?.some((account) => (account as { keySet?: boolean }).keySet) ? [{ engine: "opencode", signedIn: true }] : [];
  const names = shownEngineNames(config, employees, { installed, logins: [...(response.logins ?? []), ...keyed], readings: response.engines });
  const engines = Object.fromEntries(Object.entries(response.engines)
    .filter(([name]) => names.has(name))
    .map(([name, snap]) => [name, snap.available ? snap : { ...snap, unsupportedReason: REMOTE_ONLY_REASON }]));
  const scoped: EngineLimitsResponse = { ...response, engines };
  if (response.logins) scoped.logins = response.logins.filter((login) => names.has(login.engine));
  if (response.accounts) {
    const accounts = Object.fromEntries(Object.entries(response.accounts)
      .filter(([name]) => names.has(name))
      // A Claude account on the gateway cannot be used when the gateway has no claude; the remote ones still can.
      .map(([name, list]) => [name, name === "claude" && !response.engines.claude?.available ? list.filter((a) => a.location.kind === "remote") : list] as const)
      .filter(([, list]) => list.length > 0));
    if (Object.keys(accounts).length > 0) scoped.accounts = accounts;
    else delete scoped.accounts;
  }
  return scoped;
}

function engineSections(config: HundredfoldConfig): [string, Record<string, unknown>][] {
  return Object.entries(config.engines as unknown as Record<string, unknown>).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]));
}

function addAccountLinks(names: Set<string>, accounts: unknown): void {
  if (!isRecord(accounts)) return;
  for (const account of Object.values(accounts)) {
    if (isRecord(account)) addLinks(names, account.fallback);
  }
}

function addName(names: Set<string>, name: unknown): void {
  if (typeof name === "string" && name.trim()) names.add(name.trim());
}

function addLinks(names: Set<string>, entries: unknown): void {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    const link = fallbackLinkOf(entry);
    if (link) names.add(link.engine);
    for (const member of fallbackGroupOf(entry)?.group ?? []) names.add(member.engine);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
