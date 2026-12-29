/** What this gateway asks of one host: its settings there as the policy `sync` carries (contracts/host.md, "State"). */
import { workGrantsBackend, workGrantsWrapOn, type WorkGrantsConfig, type WorkGrantsHostConfig } from "./config.js";
import { combineHeavy } from "./heavy.js";
import { DEFAULT_HEAVY_RULES } from "./heavy-defaults.js";
import type { HeavyRule, HostPolicy } from "./types.js";

export const HOST_NUMBER_NAMES = [
  "grantCpus", "grantSize", "sessionCpus", "sessionsCpus", "containerCpus", "atOnce", "waitMinutes", "runMinutes",
] as const;

type Numbers = Record<(typeof HOST_NUMBER_NAMES)[number], number | null>;

export const hostNumbers = (settings: WorkGrantsHostConfig | undefined): Numbers =>
  Object.fromEntries(HOST_NUMBER_NAMES.map((name) => [name, settings?.[name] ?? null])) as Numbers;

export const hostSettings = (config: { workGrants?: WorkGrantsConfig | null }, host: string): WorkGrantsHostConfig | undefined => {
  const hosts = config.workGrants?.hosts;
  return hosts && Object.hasOwn(hosts, host) ? hosts[host] : undefined;
};

/** Null when this gateway is off on the host. */
export function hostPolicy(
  config: { workGrants?: WorkGrantsConfig | null },
  host: string,
  defaults: readonly HeavyRule[] = DEFAULT_HEAVY_RULES,
): HostPolicy | null {
  const backend = workGrantsBackend(config, host);
  if (backend === "off") return null;
  const settings = hostSettings(config, host);
  return {
    version: 1,
    backend,
    ...hostNumbers(settings),
    command: settings?.command ?? null,
    wrap: workGrantsWrapOn(config),
    heavy: combineHeavy(defaults, config.workGrants?.heavy),
  };
}
