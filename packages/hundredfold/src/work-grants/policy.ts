/**
 * A gateway's policy for a host, and the numbers in force when several gateways share the host
 * (contracts/host.md, "State"). Pure: the files are `host-state.ts`'s.
 */

import type { EffectivePolicy, GrantBackend, HeavyRule, HostPolicy } from "./types.js";

/** A policy that cannot be used: a field that is not what it must be, or two that cannot both hold. */
export class PolicyError extends Error {}

function count(value: unknown, path: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new PolicyError(`${path} must be a whole number of at least 0, or null`);
  }
  return value;
}

function words(value: unknown, path: string): string[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || !value[0] || !value.every((word) => typeof word === "string")) {
    throw new PolicyError(`${path} must be a list of words, or null`);
  }
  return [...(value as string[])];
}

function flag(value: unknown, path: string): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value !== "boolean") throw new PolicyError(`${path} must be true or false`);
  return value;
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PolicyError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function heavyRule(value: unknown, path: string): HeavyRule {
  const rule = object(value, path);
  if (typeof rule.match !== "string" || !rule.match.trim()) {
    throw new PolicyError(`${path}.match must be one or more words`);
  }
  return {
    match: rule.match,
    cpus: count(rule.cpus, `${path}.cpus`),
    runMinutes: count(rule.runMinutes, `${path}.runMinutes`),
  };
}

function backend(value: unknown): GrantBackend {
  if (value !== "enforced" && value !== "command") {
    throw new PolicyError('policy.backend must be "enforced" or "command"');
  }
  return value;
}

/** Reads a policy from JSON. Keys it does not know are dropped. Throws {@link PolicyError}. */
export function parsePolicy(value: unknown): HostPolicy {
  const raw = object(value, "policy");
  if (raw.version !== 1) throw new PolicyError("policy.version must be 1");
  const heavy = raw.heavy ?? [];
  if (!Array.isArray(heavy)) throw new PolicyError("policy.heavy must be a list");
  return {
    version: 1,
    backend: backend(raw.backend),
    grantCpus: count(raw.grantCpus, "policy.grantCpus"),
    grantSize: count(raw.grantSize, "policy.grantSize"),
    sessionCpus: count(raw.sessionCpus, "policy.sessionCpus"),
    sessionsCpus: count(raw.sessionsCpus, "policy.sessionsCpus"),
    containerCpus: count(raw.containerCpus, "policy.containerCpus"),
    atOnce: count(raw.atOnce, "policy.atOnce"),
    waitMinutes: count(raw.waitMinutes, "policy.waitMinutes"),
    runMinutes: count(raw.runMinutes, "policy.runMinutes"),
    command: words(raw.command, "policy.command"),
    wrap: flag(raw.wrap, "policy.wrap"),
    heavy: heavy.map((rule, index) => heavyRule(rule, `policy.heavy[${index}]`)),
  };
}

export const DEFAULT_WAIT_MINUTES = 25;
export const DEFAULT_RUN_MINUTES = 60;

/** The CPUs containers are given when a policy says nothing of them. */
export const defaultContainerCpus = (cpus: number): number => Math.max(1, Math.floor(cpus * (3 / 16)));

/** A policy with every number set. 0 still means "no limit" where the contract says so. */
function filled(policy: HostPolicy, cpus: number): EffectivePolicy {
  const share = (fraction: number, least: number) => Math.max(least, Math.floor(cpus * fraction));
  return {
    version: 1,
    backend: policy.backend,
    grantCpus: Math.max(1, policy.grantCpus ?? share(1 / 2, 1)),
    grantSize: Math.max(1, policy.grantSize ?? share(1 / 8, 2)),
    sessionCpus: policy.sessionCpus ?? share(1 / 16, 1),
    sessionsCpus: policy.sessionsCpus ?? share(3 / 16, 1),
    containerCpus: policy.containerCpus ?? defaultContainerCpus(cpus),
    atOnce: policy.atOnce,
    waitMinutes: policy.waitMinutes ?? DEFAULT_WAIT_MINUTES,
    runMinutes: Math.max(1, policy.runMinutes ?? DEFAULT_RUN_MINUTES),
    command: policy.command,
  };
}

/** The smallest limit given; 0 and unset are no limit, so they never remove another's. */
function smallestLimit(values: (number | null)[]): number | null {
  const limits = values.filter((value): value is number => value !== null && value > 0);
  return limits.length ? Math.min(...limits) : null;
}

/** A request's own wait, run limit and command; a person's are the smallest, and the first command. */
function ownLimits(all: EffectivePolicy[], own: EffectivePolicy | null) {
  if (own) return { waitMinutes: own.waitMinutes, runMinutes: own.runMinutes, command: own.command };
  return {
    waitMinutes: Math.min(...all.map((policy) => policy.waitMinutes)),
    runMinutes: Math.min(...all.map((policy) => policy.runMinutes)),
    command: all.find((policy) => policy.command)?.command ?? null,
  };
}

function sharedBackend(policies: [string, HostPolicy][]): GrantBackend {
  const [first, firstPolicy] = policies[0];
  const other = policies.find(([, policy]) => policy.backend !== firstPolicy.backend);
  if (other) {
    throw new PolicyError(
      `two gateways set different backends on this host: ${first} is ${firstPolicy.backend}, ${other[0]} is ${other[1].backend}`,
    );
  }
  return firstPolicy.backend;
}

/**
 * The numbers in force for one asker: a gateway, or (null) a person, which is also what the host's
 * own limits follow. Null when the asker is off: its gateway, or for a person every gateway, has no
 * policy here. Throws {@link PolicyError} when two gateways set different backends.
 *
 * Wait and run limits and the external command are the asking gateway's own. A person gets the
 * smallest wait and run, and the command of the first gateway by id.
 */
export function effectivePolicy(
  policies: ReadonlyMap<string, HostPolicy>,
  cpus: number,
  gateway: string | null,
): EffectivePolicy | null {
  if (gateway === null ? policies.size === 0 : !policies.has(gateway)) return null;
  const sorted = [...policies].sort(([a], [b]) => (a < b ? -1 : 1));
  const all = sorted.map(([, policy]) => filled(policy, cpus));
  const own = gateway === null ? null : filled(policies.get(gateway) as HostPolicy, cpus);
  const least = (pick: (policy: EffectivePolicy) => number) => Math.min(...all.map(pick));
  return {
    version: 1,
    backend: sharedBackend(sorted),
    grantCpus: least((policy) => policy.grantCpus),
    grantSize: least((policy) => policy.grantSize),
    sessionCpus: smallestLimit(all.map((policy) => policy.sessionCpus)),
    sessionsCpus: smallestLimit(all.map((policy) => policy.sessionsCpus)),
    containerCpus: smallestLimit(all.map((policy) => policy.containerCpus)),
    atOnce: smallestLimit(all.map((policy) => policy.atOnce)),
    ...ownLimits(all, own),
  };
}

/**
 * The host-wide numbers of the enforced policies alone, or null without one. Session limits follow these,
 * so that a gateway with another backend never lifts them.
 */
export function enforcedPolicy(policies: ReadonlyMap<string, HostPolicy>, cpus: number): EffectivePolicy | null {
  return effectivePolicy(new Map([...policies].filter(([, policy]) => policy.backend === "enforced")), cpus, null);
}
