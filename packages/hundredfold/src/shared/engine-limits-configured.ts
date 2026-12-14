import { fallbackGroupOf, fallbackLinkOf } from "./fallback-chain-wire.js";
import type { Employee, HundredfoldConfig } from "./types.js";

/**
 * What "configured" means for the Limits surface, stated once, from the same
 * sources employee engine resolution reads: the default engine, a block under
 * `engines`, an employee's own engine or Claude profile, and any fallback chain
 * written by the config or the employee. An engine the registry merely supports
 * is not configured, so the screen never offers a card for it.
 */
export function configuredEngineNames(config: HundredfoldConfig, employees: Iterable<Employee> = []): Set<string> {
  const names = new Set<string>();
  addName(names, config.engines.default);
  addConfigEngines(names, config.engines as unknown as Record<string, unknown>);
  for (const employee of employees) {
    addName(names, employee.engine);
    // A named profile can only be read through claude, whatever the engine line
    // says: the profile directory is a Claude Code login.
    if (employee.claudeConfigDir || employee.remoteClaudeConfigDir) addName(names, "claude");
    addLinks(names, employee.fallback);
  }
  return names;
}

function addConfigEngines(names: Set<string>, engines: Record<string, unknown>): void {
  for (const [name, section] of Object.entries(engines)) {
    if (name === "default" || !isRecord(section)) continue;
    addName(names, name);
    addLinks(names, section.fallback);
    addAccountLinks(names, section.accounts);
  }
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
