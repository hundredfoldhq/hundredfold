/** `grant sync`: the gateway's periodic call. Policy in; state, grants and load out. */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { CODENAME } from "../shared/codename.js";
import { checkAndRecord, policyFingerprint } from "./check.js";
import { containersLimited } from "./containers.js";
import {
  currentCursor, isGatewayId, openGrantsDb, readHostHealth, readPolicies, refreshSessionEnv, removePolicy, revisionOf,
  withPoliciesLocked, writePolicy,
} from "./host-state.js";
import { bootId, grantsSliceDir, hostProbe, type GrantHost } from "./host.js";
import { sampleLoad } from "./load.js";
import { effectivePolicy, enforcedPolicy, parsePolicy, PolicyError } from "./policy.js";
import { sweep } from "./queue.js";
import { sessionScopePattern } from "./session-prelude.js";
import { holdSessionsLimit, restoreSessionLimits, unlimitedScopes } from "./sessions-limit.js";
import { selectGrants } from "./store.js";
import { stopStrayScopes } from "./strays.js";
import { cpuLimit, populatedScopes, setCpuLimit, slicePath, userCgroupRoot } from "./systemd.js";
import { grantUnitNames, type EffectivePolicy, type HostHealth, type HostPolicy, type SyncRequest, type SyncResponse } from "./types.js";

/** Reads a request from JSON. Throws {@link PolicyError}. */
export function parseSyncRequest(value: unknown): SyncRequest {
  const { gateway, policy, cursor, live } = (value ?? {}) as Record<string, unknown>;
  if (!isGatewayId(gateway)) throw new PolicyError("gateway must be eight hexadecimal characters");
  if (policy === undefined) throw new PolicyError("policy must be an object, or null to turn this gateway off");
  if (typeof cursor !== "string") throw new PolicyError("cursor must be the text the last answer gave, or empty");
  if (!Array.isArray(live) || !live.every((id) => typeof id === "string")) throw new PolicyError("live must be a list of session ids");
  return { gateway, policy: policy === null ? null : parsePolicy(policy), cursor, live: live as string[] };
}

interface Units {
  /** The folder of the sessions' slice. */
  sessionsDir: string;
  /** Populated session scopes of this gateway. */
  sessionScopes: string[];
  /** Every populated grant scope. */
  grantScopes: string[];
}

/** Null on a host with no user manager. */
function liveUnits(host: GrantHost, gateway: string): Units | null {
  try {
    const names = grantUnitNames(host.unitPrefix);
    const root = userCgroupRoot(host.env);
    const sessionsDir = slicePath(root, names.sessionsSlice);
    const sessions = populatedScopes(sessionsDir);
    return {
      sessionsDir,
      sessionScopes: [...sessions].filter((unit) => unit.startsWith(`${host.unitPrefix}-session-${gateway}-`)),
      grantScopes: [...populatedScopes(slicePath(root, names.grantsSlice))],
    };
  } catch {
    return null;
  }
}

function lift(host: GrantHost, units: readonly string[]): void {
  for (const unit of units) {
    try {
      setCpuLimit(unit, null, host.env);
    } catch {
      // Ended since it was listed.
    }
  }
}

/** Whether limits of ours may be left on this host, which is when there is something to lift. */
const wasLimited = (database: Database.Database): boolean =>
  database.prepare("SELECT 1 FROM meta WHERE key = 'limited'").get() !== undefined;

function recordLimited(database: Database.Database, limited: boolean): void {
  database.prepare(limited ? "INSERT OR IGNORE INTO meta (key, value) VALUES ('limited', 1)" : "DELETE FROM meta WHERE key = 'limited'").run();
}

/** A running grant's cap that is missing or higher than its row says is put back. */
function restoreCaps(host: GrantHost, database: Database.Database, scopes: readonly string[]): void {
  const slice = grantsSliceDir(host);
  for (const unit of scopes) {
    const cpus = selectGrants(database, "WHERE unit = ?", unit)[0]?.cpus;
    if (!slice || !cpus || (cpuLimit(path.join(slice, unit)) ?? Infinity) <= cpus) continue;
    try {
      setCpuLimit(unit, cpus, host.env);
    } catch {
      // Ended since it was listed.
    }
  }
}

/** While any policy is left running grants keep their caps; with the last one they are lifted. */
function applyGrantCaps(host: GrantHost, database: Database.Database, anyPolicy: boolean, scopes: readonly string[]): void {
  if (anyPolicy) restoreCaps(host, database, scopes);
  else lift(host, scopes);
}

/**
 * The sessions' ceiling from the enforced policies, and the caps on running grants. The grants slice has no
 * limit. A host that never had a limit of ours is left alone. Returns why a limit does not hold.
 */
function applyLimits(host: GrantHost, database: Database.Database): string | null {
  const policies = readPolicies(host.stateDir);
  const enforced = enforcedPolicy(policies, host.cpus);
  const units = liveUnits(host, "");
  if (!units || (!enforced && !wasLimited(database))) return null;
  // Marked before anything is set and cleared after everything is lifted, so one cut short is finished by the next.
  recordLimited(database, true);
  const problem = holdSessionsLimit(host, enforced?.sessionsCpus ?? null);
  applyGrantCaps(host, database, policies.size > 0, units.grantScopes);
  // Grants keep their caps while any policy is left, so there is something to lift until the last has gone.
  if (policies.size === 0) recordLimited(database, false);
  return problem;
}

/** The folder that holds this host's command, as sessions should find it on their `PATH`. */
export function commandFolder(script: string, env: NodeJS.ProcessEnv): string | null {
  const real = (file: string) => {
    try {
      return fs.realpathSync(file);
    } catch {
      return null;
    }
  };
  const folders = [...(env.PATH ?? "").split(path.delimiter), path.dirname(process.execPath)].filter(Boolean);
  return folders.find((folder) => real(path.join(folder, CODENAME)) === real(script)) ?? null;
}

const cliScript = (): string => fileURLToPath(new URL("../../bin/hundredfold.js", import.meta.url));

/** A failed check is made again after this, so that one slow moment does not switch a host off. */
export const FAILED_CHECK_KEPT_MS = 5 * 60_000;

/** Whether a check recorded earlier no longer stands for this host, in this boot and with these policies. */
export function isStale(recorded: HostHealth, policy: string, boot: string | null, now: number): boolean {
  if (recorded.bootId !== boot || recorded.policy !== policy) return true;
  return recorded.state === "not-working" && now - recorded.checkedAt >= FAILED_CHECK_KEPT_MS;
}

/** The last check, made again when the policies changed, after a boot, after an `--auto` failure and when a failed one is old. */
function currentHealth(host: GrantHost): HostHealth {
  const recorded = readHostHealth(host.stateDir);
  if (readPolicies(host.stateDir).size === 0) {
    return { state: "ready", reason: null, checkedAt: Date.now(), bootId: bootId(), policy: "" };
  }
  const current = recorded && !isStale(recorded, policyFingerprint(host.stateDir), bootId(), Date.now());
  return current ? recorded : checkAndRecord(host).health;
}

interface Numbers {
  effective: EffectivePolicy | null;
  /** The limit each of the asking gateway's sessions is to have here; null where its policy gives them none. */
  sessionCpus: number | null;
  gateways: number;
  /** Set when the policies here cannot be used together. */
  problem: string | null;
}

function numbersInForce(host: GrantHost, gateway: string): Numbers {
  let sessionCpus: number | null = null;
  try {
    const policies = readPolicies(host.stateDir);
    // The enforced policies alone give sessions their limit, so it holds while two backends are set.
    if (policies.get(gateway)?.backend === "enforced") sessionCpus = enforcedPolicy(policies, host.cpus)?.sessionCpus ?? null;
    const effective = effectivePolicy(policies, host.cpus, gateway) ?? effectivePolicy(policies, host.cpus, null);
    return { effective, sessionCpus, gateways: policies.size, problem: null };
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    return { effective: null, sessionCpus, gateways: 0, problem: error.message };
  }
}

/** Whether any gateway has a policy here, one that cannot be read included. */
function hasPolicies(stateDir: string): boolean {
  try {
    return readPolicies(stateDir).size > 0;
  } catch (error) {
    if (error instanceof PolicyError) return true;
    throw error;
  }
}

/** Grants that outlived the last policy run with no cap: they get it back before the first new one lets others start. */
function capBeforeFirstPolicy(host: GrantHost, database: Database.Database): void {
  const scopes = hasPolicies(host.stateDir) ? [] : (liveUnits(host, "")?.grantScopes ?? []);
  if (!scopes.length) return;
  recordLimited(database, true);
  restoreCaps(host, database, scopes);
}

function storePolicy(host: GrantHost, database: Database.Database, gateway: string, policy: HostPolicy | null): void {
  if (policy) {
    capBeforeFirstPolicy(host, database);
    return writePolicy(host.stateDir, gateway, policy);
  }
  removePolicy(host.stateDir, gateway);
  // Its own sessions lose their cap; its running grants keep theirs while another gateway is left.
  lift(host, liveUnits(host, gateway)?.sessionScopes ?? []);
}

/** Applies the limits; a failure to is why the host is not working. Two backends lift nothing. */
function applyNumbers(host: GrantHost, database: Database.Database, numbers: Numbers): string | null {
  try {
    return applyLimits(host, database) ?? numbers.problem;
  } catch (error) {
    if (error instanceof PolicyError) return numbers.problem;
    return `the CPU limits could not be set: ${(error as Error).message.split("\n")[0]}`;
  }
}

function changedGrants(database: Database.Database, cursor: string) {
  return database.transaction(() => {
    const from = revisionOf(database, cursor);
    return {
      cursor: currentCursor(database),
      full: from === 0,
      grants: selectGrants(database, "WHERE revision > ? ORDER BY revision", from),
    };
  })();
}

/** A live session is not covered with no scope, or with one that has no limit. */
function uncoveredSessions(host: GrantHost, request: SyncRequest, cpus: number | null): number {
  if (cpus === null) return 0;
  const units = liveUnits(host, request.gateway);
  const scopes = units?.sessionScopes ?? [];
  const unlimited = new Set(units ? unlimitedScopes(units.sessionsDir, scopes) : []);
  return request.live.filter((id) => {
    const [before] = sessionScopePattern(request.gateway, id, host.unitPrefix).split("*");
    const own = scopes.filter((unit) => unit.startsWith(before));
    return own.length === 0 || own.some((unit) => unlimited.has(unit));
  }).length;
}

/** Stores the policy and sets everything that follows from the policies there are now. */
function applyPolicy(host: GrantHost, database: Database.Database, request: SyncRequest, script: string) {
  return withPoliciesLocked(host.stateDir, () => {
    storePolicy(host, database, request.gateway, request.policy);
    const numbers = numbersInForce(host, request.gateway);
    const problem = applyNumbers(host, database, numbers);
    // Only its own: another gateway's scopes are never touched.
    const units = numbers.sessionCpus === null ? null : liveUnits(host, request.gateway);
    if (units) restoreSessionLimits(host, units.sessionsDir, units.sessionScopes, numbers.sessionCpus!);
    refreshSessionEnv(host.stateDir, host.cpus, commandFolder(script, host.env));
    return { numbers, health: problem ? { state: "not-working" as const, reason: problem } : currentHealth(host) };
  });
}

export function syncHost(host: GrantHost, request: SyncRequest): SyncResponse {
  const database = openGrantsDb(host.stateDir);
  try {
    const script = cliScript();
    const { numbers, health } = applyPolicy(host, database, request, script);
    const probe = hostProbe(host);
    const now = Date.now();
    sweep(database, probe, now);
    stopStrayScopes(host, database, now);
    return {
      version: 1,
      state: health.state,
      reason: health.reason,
      cpus: host.cpus,
      effective: numbers.effective,
      gateways: numbers.gateways,
      containersLimited: containersLimited(),
      cli: [process.execPath, script],
      ...changedGrants(database, request.cursor),
      load: sampleLoad(host, database, request.gateway, now),
      uncovered: uncoveredSessions(host, request, numbers.sessionCpus),
    };
  } finally {
    database.close();
  }
}
