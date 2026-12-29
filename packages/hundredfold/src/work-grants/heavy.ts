/**
 * The heavy commands a host is told of: the defaults, less what the operator removed, plus what they added. A rule of
 * theirs with a default's `match` takes its place.
 */
import type { HeavyRule } from "./types.js";

/** A rule as `config.yaml` writes it: its size and time may be left out. */
export type HeavyRuleSetting = Pick<HeavyRule, "match"> & Partial<Omit<HeavyRule, "match">>;

export interface HeavySettings {
  add?: HeavyRuleSetting[] | null;
  remove?: string[] | null;
}

export const heavyRule = ({ match, cpus, runMinutes }: HeavyRuleSetting): HeavyRule =>
  ({ match, cpus: cpus ?? null, runMinutes: runMinutes ?? null });

export function combineHeavy(defaults: readonly HeavyRule[], settings: HeavySettings | null | undefined): HeavyRule[] {
  const added = (settings?.add ?? []).map(heavyRule);
  const dropped = new Set([...(settings?.remove ?? []), ...added.map((rule) => rule.match)]);
  return [...defaults.filter((rule) => !dropped.has(rule.match)), ...added];
}
