/** The `workGrants` block of config.yaml (specs/021-work-grants/contracts/gateway.md): its shape, its checks and what it says about a host. */
import { isRemoteTarget, sshDestination, validateDestination } from "../shared/remote-target.js";
import type { RemoteTarget } from "../shared/types.js";
import type { HeavySettings } from "./heavy.js";
import { DEFAULT_HEAVY_RULES } from "./heavy-defaults.js";
import type { GrantBackend } from "./types.js";

export type WorkGrantsBackend = "off" | GrantBackend;

/** One host's settings. An unset number is worked out on the host, which knows its CPU count. */
export interface WorkGrantsHostConfig {
  backend?: WorkGrantsBackend;
  grantCpus?: number | null;
  grantSize?: number | null;
  sessionCpus?: number | null;
  sessionsCpus?: number | null;
  containerCpus?: number | null;
  atOnce?: number | null;
  waitMinutes?: number | null;
  runMinutes?: number | null;
  command?: string[] | null;
}

export interface WorkGrantsConfig {
  /** Off unless `true`. */
  enabled?: boolean;
  /** `local` is the gateway's own machine; other keys are remote destinations, as `user@host` or `host`. */
  hosts?: Record<string, WorkGrantsHostConfig> | null;
  /** On unless `false`. */
  wrap?: boolean;
  heavy?: HeavySettings | null;
}

export const LOCAL_HOST = "local";

type WithWorkGrants = { workGrants?: WorkGrantsConfig | null };

export const workGrantsOn = (config: WithWorkGrants): boolean => config.workGrants?.enabled === true;

export const workGrantsWrapOn = (config: WithWorkGrants): boolean => config.workGrants?.wrap !== false;

/** The key under `workGrants.hosts` for the machine `target` runs on. */
export const workGrantsHostKey = (target: RemoteTarget | undefined): string =>
  isRemoteTarget(target) ? sshDestination(target) : LOCAL_HOST;

/** The backend of one host: `off` while the feature is off, and for a host the config does not name. */
export function workGrantsBackend(config: WithWorkGrants, host: string): WorkGrantsBackend {
  const hosts = config.workGrants?.hosts;
  if (!workGrantsOn(config) || !hosts || !Object.hasOwn(hosts, host)) return "off";
  return hosts[host]?.backend ?? "off";
}

type Obj = Record<string, unknown>;
type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const isUnset = (value: unknown): boolean => value === undefined || value === null;
const isBoolean: Check = (value) => typeof value === "boolean";
const isText: Check = (value) => typeof value === "string" && value.trim() !== "";
const atLeast = (minimum: number): Check => (value) => Number.isInteger(value) && (value as number) >= minimum;

const BACKENDS: readonly unknown[] = ["off", "enforced", "command"];

const withoutNulls = (item: unknown): unknown =>
  isObject(item) ? Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null)) : item;

/**
 * A config about to be written by a Settings save, without the nulls inside `heavy.add`: a null number is unset and is
 * not written. Elsewhere a save's nulls already remove their key, but a list is replaced as sent.
 */
export function withoutUnsetRuleNumbers(config: Obj): Obj {
  const block = config.workGrants;
  if (!isObject(block) || !isObject(block.heavy) || !Array.isArray(block.heavy.add)) return config;
  return { ...config, workGrants: { ...block, heavy: { ...block.heavy, add: block.heavy.add.map(withoutNulls) } } };
}

/** The least each number of a host may be: 0 is "no limit" for those that start at it. */
const HOST_NUMBERS: Readonly<Record<string, number>> = {
  grantCpus: 1, grantSize: 1, sessionCpus: 0, sessionsCpus: 0, containerCpus: 0, atOnce: 0, waitMinutes: 1, runMinutes: 1,
};

/** The problem with `value` at `path`, when it is set and fails `ok`. */
function check(path: string, value: unknown, ok: Check, wanted: string): string[] {
  return isUnset(value) || ok(value) ? [] : [`${path}: must be ${wanted} (got ${JSON.stringify(value)})`];
}

/** A block at `path` and what is wrong with it as one: not a mapping, or holding a setting nothing reads. */
function mapping(path: string, value: unknown, keys?: readonly string[]): { block: Obj; problems: string[] } {
  if (isUnset(value)) return { block: {}, problems: [] };
  if (!isObject(value)) return { block: {}, problems: [`${path}: must be a mapping`] };
  const unknown = keys ? Object.keys(value).filter((key) => !keys.includes(key)) : [];
  return { block: value, problems: unknown.map((key) => `${path}.${key}: is not a setting`) };
}

function list(path: string, value: unknown, each: (item: unknown, path: string) => string[]): string[] {
  if (isUnset(value)) return [];
  if (!Array.isArray(value)) return [`${path}: must be a list`];
  return value.flatMap((item, index) => each(item, `${path}[${index}]`));
}

const textItem = (item: unknown, path: string): string[] => (isText(item) ? [] : [`${path}: must be a non-empty string`]);

function commandProblems(path: string, block: Obj): string[] {
  const command = block.command;
  if (isUnset(command)) return block.backend === "command" ? [`${path}.command: is needed when backend is command`] : [];
  if (Array.isArray(command) && command.length === 0) return [`${path}.command: must name a program`];
  return list(`${path}.command`, command, textItem);
}

function hostKeyProblems(path: string, key: string): string[] {
  if (key === LOCAL_HOST) return [];
  const at = key.indexOf("@");
  const problem = at === 0 ? true : validateDestination(key.slice(at + 1), at > 0 ? key.slice(0, at) : "");
  return problem ? [`${path}: must be "${LOCAL_HOST}" or a remote destination (host or user@host)`] : [];
}

function hostProblems([key, value]: [string, unknown]): string[] {
  const path = `workGrants.hosts.${key}`;
  const { block, problems } = mapping(path, value, ["backend", "command", ...Object.keys(HOST_NUMBERS)]);
  return [
    ...hostKeyProblems(path, key),
    ...problems,
    ...check(`${path}.backend`, block.backend, (backend) => BACKENDS.includes(backend), "off, enforced or command"),
    ...Object.entries(HOST_NUMBERS).flatMap(([name, minimum]) =>
      check(`${path}.${name}`, block[name], atLeast(minimum), `a whole number of at least ${minimum}`)),
    ...commandProblems(path, block),
  ];
}

function ruleProblems(item: unknown, path: string): string[] {
  const { block, problems } = mapping(path, item ?? false, ["match", "cpus", "runMinutes"]);
  if (problems.length > 0 && !isObject(item)) return problems;
  return [
    ...problems,
    ...(isText(block.match) ? [] : [`${path}.match: must be the words a command starts with`]),
    ...check(`${path}.cpus`, block.cpus, atLeast(1), "a whole number of at least 1"),
    ...check(`${path}.runMinutes`, block.runMinutes, atLeast(1), "a whole number of at least 1"),
  ];
}

function heavyProblems(value: unknown): string[] {
  const { block, problems } = mapping("workGrants.heavy", value, ["add", "remove"]);
  return [
    ...problems,
    ...list("workGrants.heavy.add", block.add, ruleProblems),
    ...list("workGrants.heavy.remove", block.remove, textItem),
  ];
}

/** What is wrong with the block, each problem named by its path. The same from the file and from Settings. */
export function workGrantsConfigProblems(value: unknown): string[] {
  const { block, problems } = mapping("workGrants", value, ["enabled", "hosts", "wrap", "heavy"]);
  const hosts = mapping("workGrants.hosts", block.hosts);
  return [
    ...problems,
    ...check("workGrants.enabled", block.enabled, isBoolean, "true or false"),
    ...check("workGrants.wrap", block.wrap, isBoolean, "true or false"),
    ...hosts.problems,
    ...Object.entries(hosts.block).flatMap(hostProblems),
    ...heavyProblems(block.heavy),
  ];
}

/**
 * What is accepted and ignored, each named by its path: a `remove` name that is no default. A later version may rename a
 * default, and that must never keep a gateway from starting.
 */
export function workGrantsConfigWarnings(config: WorkGrantsConfig | null | undefined, defaults = DEFAULT_HEAVY_RULES): string[] {
  return (config?.heavy?.remove ?? []).flatMap((name, index) => (defaults.some((rule) => rule.match === name) ? [] : [
    `workGrants.heavy.remove[${index}]: is no default command, so it removes nothing (got ${JSON.stringify(name)})`,
  ]));
}
