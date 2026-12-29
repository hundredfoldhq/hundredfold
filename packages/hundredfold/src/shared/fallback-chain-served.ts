import { fallbackGroupOf, fallbackLinkOf, type FallbackChainEntry, type FallbackLink } from "./fallback-chain-wire.js";
import { logger } from "./logger.js";
import { engineCatalogDiscovered } from "./models.js";
import { isKnownClaudeModelId } from "./model-pricing.js";
import type { Employee, HundredfoldConfig, ModelRegistry } from "./types.js";

/**
 * A link naming a model its engine does not serve can never run: the chain skips it as `model-not-served`.
 * The registry is not known when a config or an employee file loads, so this is advisory, like the opencode
 * chain problems: it is reported beside the chain (`problems`) and warned about once the models were discovered.
 * Only an engine whose catalog was discovered is judged, so the built-in list shown before discovery lands
 * (or after it failed) never reads as a model that is not served.
 */

/** Whether the engine's registry entry lists models and none of them is the link's model. */
export function linkModelNotServed(registry: ModelRegistry, link: FallbackLink): boolean {
  const entry = registry[link.engine];
  if (link.model === undefined || entry?.available !== true || entry.models.length === 0 || entry.models.some((model) => model.id === link.model)) return false;
  // The Claude CLI's list is what it offers to choose from, not every id it accepts: a model the gateway prices is real.
  return !(link.engine === "claude" && isKnownClaudeModelId(link.model));
}

/** The links of a written chain, groups expanded to their members, with where each is written. */
function writtenLinks(where: string, chain: readonly FallbackChainEntry[]): { at: string; link: FallbackLink }[] {
  return chain.flatMap((entry, index) => {
    const group = fallbackGroupOf(entry);
    if (group) return group.group.map((link, member) => ({ at: `${where}[${index}].group[${member}]`, link }));
    const link = fallbackLinkOf(entry);
    return link ? [{ at: `${where}[${index}]`, link }] : [];
  });
}

/** The problems of one written chain: a link naming a model its engine's discovered catalog does not list. opencode links are judged by the opencode chain check, which knows its accounts. */
export function unservedLinkProblems(where: string, chain: readonly FallbackChainEntry[] | undefined, registry: ModelRegistry): string[] {
  return writtenLinks(where, chain ?? []).flatMap(({ at, link }) =>
    link.engine !== "opencode" && engineCatalogDiscovered(link.engine) && linkModelNotServed(registry, link)
      ? [`${at}: model "${link.model}" is not served by ${link.engine}, so this link is always skipped (model-not-served)`]
      : []);
}

/** An employee's own written chain judged here, none for one on a remote host: that host's catalog, which this gateway does not hold, says what it serves. */
export function employeeUnservedProblems(employee: Employee, registry: ModelRegistry): string[] {
  return employee.remoteHost ? [] : unservedLinkProblems("fallback", employee.fallback, registry);
}

// A message is warned about once while it stays true: the refresh that calls this runs every few hours and on
// every config reload. One that was fixed and later comes back is warned about again.
let warned = new Set<string>();

/** Warn about every written chain, the engines' and the roster's, that names a model its engine does not serve. */
export function warnUnservedLinks(config: HundredfoldConfig, registry: ModelRegistry, roster: Iterable<Employee>, warn: (message: string) => void = (message) => logger.warn(message)): void {
  const current = new Set<string>();
  const report = (owner: string, problems: string[]): void => {
    for (const problem of problems) {
      const message = `Fallback chain of ${owner}: ${problem}. Fix the model or remove the link.`;
      current.add(message);
      if (!warned.has(message)) warn(message);
    }
  };
  for (const [engine, section] of Object.entries(config.engines as unknown as Record<string, { fallback?: FallbackChainEntry[]; accounts?: Record<string, { fallback?: FallbackChainEntry[] }> } | undefined>)) {
    report(`engines.${engine}`, unservedLinkProblems("fallback", section?.fallback, registry));
    for (const [account, declared] of Object.entries(section?.accounts ?? {})) {
      report(`engines.${engine}.accounts.${account}`, unservedLinkProblems("fallback", declared?.fallback, registry));
    }
  }
  for (const employee of roster) report(`employee ${employee.name}`, employeeUnservedProblems(employee, registry));
  warned = current;
}
