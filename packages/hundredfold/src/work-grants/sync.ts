/** `grant sync`: the gateway's periodic call. Policy in; state, grants and load out. */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { CODENAME } from "../shared/codename.js";
import { checkAndRecord, policyFingerprint } from "./check.js";
import { containersLimited } from "./containers.js";
import { isGatewayId, openGrantsDb, readHostHealth, readPolicies, refreshSessionEnv, removePolicy, writePolicy } from "./host-state.js";
import { bootId, hostProbe, type GrantHost } from "./host.js";
import { sampleLoad } from "./load.js";
import { effectivePolicy, parsePolicy, PolicyError } from "./policy.js";
import { sweep } from "./queue.js";
import { selectGrants } from "./store.js";
import { stopStrayScopes } from "./strays.js";
import { populatedScopes, setCpuLimit, slicePath, userCgroupRoot } from "./systemd.js";
import { grantUnitNames, type EffectivePolicy, type HostHealth, type HostPolicy, type SyncRequest, type SyncResponse } from "./types.js";

/** Reads a request from JSON. Throws {@link PolicyError}. */
export function parseSyncRequest(value: unknown): SyncRequest {
  const { gateway, policy, cursor, live } = (value ?? {}) as Record<string, unknown>;
  if (!isGatewayId(gateway)) throw new PolicyError("gateway must be eight hexadecimal characters");
  if (policy === undefined) throw new PolicyError("policy must be an object, or null to turn this gateway off");
  if (typeof cursor !== "number" || !Number.isInteger(cursor) || cursor < 0) throw new PolicyError("cursor must be a whole number");
  if (!Array.isArray(live) || !live.every((id) => typeof id === "string")) throw new PolicyError("live must be a list of session ids");
  return { gateway, policy: policy === null ? null : parsePolicy(policy), cursor, live: live as string[] };
}

interface Units {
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
    const sessions = populatedScopes(slicePath(root, names.sessionsSlice));
    return {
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

/** A turned-off gateway's own sessions and running grants lose their caps. */
function liftGateway(host: GrantHost, database: Database.Database, gateway: string): void {
  const units = liveUnits(host, gateway);
  if (!units) return;
  const running = selectGrants(database, "WHERE gateway = ? AND ended_at IS NULL AND unit IS NOT NULL", gateway);
  lift(host, [...units.sessionScopes, ...running.map((row) => row.unit as string).filter((unit) => units.grantScopes.includes(unit))]);
}

/** Whether we have set limits on this host, which is when there is something to lift. */
const wasLimited = (database: Database.Database): boolean =>
  database.prepare("SELECT 1 FROM meta WHERE key = 'limited'").get() !== undefined;

function recordLimited(database: Database.Database, limited: boolean): void {
  database.prepare(limited ? "INSERT OR IGNORE INTO meta (key, value) VALUES ('limited', 1)" : "DELETE FROM meta WHERE key = 'limited'").run();
}

function setSlices(host: GrantHost, enforced: EffectivePolicy | null): void {
  const names = grantUnitNames(host.unitPrefix);
  setCpuLimit(names.grantsSlice, enforced?.grantCpus ?? null, host.env);
  setCpuLimit(names.sessionsSlice, enforced?.sessionsCpus ?? null, host.env);
}

/**
 * Sets the two slices from the policies there are; with none enforced, every limit of ours is lifted.
 * A host that never had a limit of ours is left alone.
 */
function applyLimits(host: GrantHost, database: Database.Database, policy: EffectivePolicy | null): void {
  const units = liveUnits(host, "");
  const enforced = policy?.backend === "enforced" ? policy : null;
  if (!units || (!enforced && !wasLimited(database))) return;
  setSlices(host, enforced);
  if (!policy) lift(host, units.grantScopes);
  recordLimited(database, enforced !== null);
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

/** The last check, made again when the policies changed, after a boot and after an `--auto` failure. */
function currentHealth(host: GrantHost): HostHealth {
  const recorded = readHostHealth(host.stateDir);
  if (readPolicies(host.stateDir).size === 0) {
    return { state: "ready", reason: null, checkedAt: Date.now(), bootId: bootId(), policy: "" };
  }
  const stale = !recorded || recorded.bootId !== bootId() || recorded.policy !== policyFingerprint(host.stateDir);
  return stale ? checkAndRecord(host).health : recorded;
}

interface Numbers {
  effective: EffectivePolicy | null;
  gateways: number;
  /** Set when the policies here cannot be used together. */
  problem: string | null;
}

function numbersInForce(host: GrantHost, gateway: string): Numbers {
  try {
    const policies = readPolicies(host.stateDir);
    const effective = effectivePolicy(policies, host.cpus, gateway) ?? effectivePolicy(policies, host.cpus, null);
    return { effective, gateways: policies.size, problem: null };
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error;
    return { effective: null, gateways: 0, problem: error.message };
  }
}

function storePolicy(host: GrantHost, database: Database.Database, gateway: string, policy: HostPolicy | null): void {
  if (policy) return writePolicy(host.stateDir, gateway, policy);
  removePolicy(host.stateDir, gateway);
  liftGateway(host, database, gateway);
}

/** Applies the limits; a failure to is why the host is not working. */
function applyNumbers(host: GrantHost, database: Database.Database, numbers: Numbers): string | null {
  if (numbers.problem) return numbers.problem;
  try {
    applyLimits(host, database, numbers.effective);
    return null;
  } catch (error) {
    return `the CPU limits could not be set: ${(error as Error).message.split("\n")[0]}`;
  }
}

function changedGrants(database: Database.Database, cursor: number) {
  return database.transaction(() => {
    const counter = database.prepare("SELECT value FROM meta WHERE key = 'revision'").get() as { value: number } | undefined;
    const current = counter?.value ?? 0;
    // A cursor newer than the database is from one that has since been made again.
    const from = cursor > current ? 0 : cursor;
    return { cursor: current, grants: selectGrants(database, "WHERE revision > ? ORDER BY revision", from) };
  })();
}

function uncoveredSessions(host: GrantHost, request: SyncRequest, effective: EffectivePolicy | null): number {
  if (effective?.backend !== "enforced" || effective.sessionCpus === null) return 0;
  const scopes = liveUnits(host, request.gateway)?.sessionScopes ?? [];
  const prefix = `${host.unitPrefix}-session-${request.gateway}-`;
  return request.live.filter((id) => !scopes.some((unit) => unit.startsWith(`${prefix}${id.slice(0, 8)}-`))).length;
}

export function syncHost(host: GrantHost, request: SyncRequest): SyncResponse {
  const database = openGrantsDb(host.stateDir);
  try {
    const script = cliScript();
    storePolicy(host, database, request.gateway, request.policy);
    const numbers = numbersInForce(host, request.gateway);
    const problem = applyNumbers(host, database, numbers);
    refreshSessionEnv(host.stateDir, host.cpus, commandFolder(script, host.env));
    const health = problem ? { state: "not-working" as const, reason: problem } : currentHealth(host);
    const probe = hostProbe(host);
    const now = Date.now();
    sweep(database, probe, now);
    stopStrayScopes(host, database, now);
    const waiting = selectGrants(database, "WHERE state = 'queued'")
      .filter((row) => row.bootId === probe.bootId && probe.isAlive({ pid: row.callerPid, start: row.callerStart })).length;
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
      load: sampleLoad(host, database, request.gateway, waiting, now),
      uncovered: uncoveredSessions(host, request, numbers.effective),
    };
  } finally {
    database.close();
  }
}
