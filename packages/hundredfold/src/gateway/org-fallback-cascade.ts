import type { HundredfoldConfig, Employee } from "../shared/types.js";
import { resolveOrgHierarchy } from "./org-hierarchy.js";
import { validateEmployeeUpdate } from "./org.js";
import { updateEmployeeYaml } from "./org-yaml-files.js";
import type { FallbackWrittenEntry } from "../shared/fallback-chain-wire.js";

/**
 * The employees a fallback change cascades to: everything below `name` in the org
 * tree (the map's reporting lines, including the default parents it infers).
 *
 * A direct report is always included. A deeper descendant is included only when it
 * is in the same department as `name`, and the walk goes on only through included
 * employees, so a report in another department keeps its own team's chains.
 * Built-in system employees are left out: their fallback is not writable.
 */
export function fallbackCascadeReports(registry: Map<string, Employee>, name: string, skip?: (employee: Employee) => boolean): string[] {
  const own = registry.get(name);
  if (!own) return [];
  const nodes = resolveOrgHierarchy(registry).nodes;
  const reachable = (who: string, direct: boolean): boolean => {
    const member = registry.get(who);
    return !!member && cascadesTo(member, own, direct, skip);
  };
  const included: string[] = [];
  const seen = new Set<string>([name]);
  let level = nodes[name]?.directReports ?? [];
  for (let direct = true; level.length > 0; direct = false) {
    const next: string[] = [];
    for (const who of level) {
      if (seen.has(who)) continue;
      seen.add(who);
      if (!reachable(who, direct)) continue;
      included.push(who);
      next.push(...(nodes[who]?.directReports ?? []));
    }
    level = next;
  }
  return included;
}

/**
 * Whether a fallback change reaches this report: a direct one, or a deeper one in the same department, never a system employee
 * and never one `skip` names: a person's own employees keep what their person saved (call C81).
 */
function cascadesTo(member: Employee, own: Employee, direct: boolean, skip: ((employee: Employee) => boolean) | undefined): boolean {
  return !member.system && !skip?.(member) && (direct || member.department === own.department);
}

/** What a cascade writes to each report: its chain, or null to inherit. */
export type FallbackCascadeUpdates = Map<string, { fallback: FallbackWrittenEntry[] | null }>;

export interface FallbackCascadeProblem {
  name: string;
  error: string;
}

/** Each report's validation of `fallback` as its own update (a chain naming the report's own target is invalid for it), or the problems that stop the cascade. */
export function checkFallbackCascade(
  config: HundredfoldConfig, registry: Map<string, Employee>, reports: string[], fallback: FallbackWrittenEntry[] | null,
): { ok: true; updates: FallbackCascadeUpdates } | { ok: false; problems: FallbackCascadeProblem[] } {
  const updates: FallbackCascadeUpdates = new Map();
  const problems: FallbackCascadeProblem[] = [];
  for (const report of reports) {
    const current = registry.get(report);
    if (!current) { problems.push({ name: report, error: "not in the roster" }); continue; }
    const result = validateEmployeeUpdate(config, current, { fallback });
    if (!result.ok) problems.push({ name: report, error: result.error ?? "invalid update" });
    else updates.set(report, { fallback: result.updates?.fallback ?? null });
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, updates };
}

export interface FallbackCascadeOutcome {
  changed: string[];
  failed: FallbackCascadeProblem[];
}

/** Write each report's chain, one file at a time; a write that fails is named and the rest still go ahead. */
export function writeFallbackCascade(updates: FallbackCascadeUpdates): FallbackCascadeOutcome {
  const outcome: FallbackCascadeOutcome = { changed: [], failed: [] };
  for (const [name, update] of updates) {
    if (updateEmployeeYaml(name, update)) outcome.changed.push(name);
    else outcome.failed.push({ name, error: "the employee file could not be written" });
  }
  return outcome;
}

/** A PATCH body split into the employee's fields and the `applyToReports` request flag (not a field), or why the flag is refused. */
export function splitApplyToReports(body: Record<string, unknown>): { ok: true; fields: Record<string, unknown>; apply: boolean } | { ok: false; error: string } {
  const { applyToReports, ...fields } = body;
  if (applyToReports !== undefined && typeof applyToReports !== "boolean") return { ok: false, error: "applyToReports must be a boolean" };
  if (applyToReports === true && fields.fallback === undefined) return { ok: false, error: "applyToReports needs a fallback to apply" };
  return { ok: true, fields, apply: applyToReports === true };
}

/**
 * Check every report's chain against its own target before any file is written, so a chain one of them
 * cannot take refuses the whole request, nothing half-applied: the 400 body, or the checked updates.
 */
export function planFallbackCascade(
  config: HundredfoldConfig, registry: Map<string, Employee>, name: string, fallback: FallbackWrittenEntry[] | null,
  skip?: (employee: Employee) => boolean,
): { ok: true; updates: FallbackCascadeUpdates } | { ok: false; body: Record<string, unknown> } {
  const checked = checkFallbackCascade(config, registry, fallbackCascadeReports(registry, name, skip), fallback);
  if (checked.ok) return checked;
  const why = checked.problems.map((p) => `${p.name}: ${p.error}`).join("; ");
  return { ok: false, body: { error: `the fallback cannot be applied to every report, so nothing was changed (${why})`, failed: checked.problems, changed: [] } };
}
