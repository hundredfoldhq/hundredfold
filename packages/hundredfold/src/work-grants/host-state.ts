/**
 * What a host keeps for work grants (contracts/host.md, "State"): one policy per gateway, the
 * `session.env` the session prelude reads, the result of the last check and the queue's database.
 *
 * Every function takes the state directory, so a test uses one of its own. {@link grantsStateDir} is
 * the real one.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { runSqliteBusyRetry } from "../sessions/migrate.js";
import { CODENAME } from "../shared/codename.js";
import { assertLocalDatabasePath } from "../shared/local-db-guard.js";
import { enforceOwnerOnlyDirectory } from "../shared/owner-only.js";
import { enforcedPolicy, parsePolicy, PolicyError } from "./policy.js";
import type { GrantRow, HostHealth, HostPolicy } from "./types.js";

/**
 * Under the home the password database gives, never `HOME` or `XDG_STATE_HOME`: some sessions are
 * given their own, and one that looked there would find no policy.
 */
export function grantsStateDir(): string {
  return path.join(os.userInfo().homedir, ".local", "state", CODENAME, "grants");
}

export function ensureStateDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // On Windows the folder keeps the profile's own access list: rewriting it on every call costs more than it adds.
  if (process.platform !== "win32") enforceOwnerOnlyDirectory(dir);
  return dir;
}

/** The host's CPU count. Not `availableParallelism()`, which inside a capped scope reports the cap. */
export function hostCpus(): number {
  return Math.max(1, os.cpus().length);
}

/** One holder makes a call to systemd for each unit it changes, and may change many. */
const POLICIES_LOCK_WAIT_MS = 60_000;

const GATEWAY_ID = /^[0-9a-f]{8}$/;

export function newGatewayId(): string {
  return crypto.randomBytes(4).toString("hex");
}

/** Whether `value` may name a gateway, and so a policy file. */
export function isGatewayId(value: unknown): value is string {
  return typeof value === "string" && GATEWAY_ID.test(value);
}

/** Writes a file whole: a temp file renamed over it, so a reader never sees half. */
function replaceFile(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readIfThere(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Runs `work` while no other process on the host changes a policy or anything set from the policies:
 * `session.env`, the limits on the units, the result of a check. Without it, one that read the policies before another
 * removed the last would put a limit back that nothing removes again. The lock is an open transaction on a
 * file of its own, so it goes with its process, and the queue is not held up. It does not nest.
 */
export function withPoliciesLocked<T>(dir: string, work: () => T): T {
  const file = path.join(ensureStateDir(dir), "policies.lock");
  assertLocalDatabasePath(file);
  const lock = new Database(file, { timeout: POLICIES_LOCK_WAIT_MS });
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return work();
  } finally {
    lock.close();
  }
}

function policyFile(dir: string, gateway: string): string {
  if (!isGatewayId(gateway)) throw new PolicyError("gateway must be eight hexadecimal characters");
  return path.join(dir, "policies", `${gateway}.json`);
}

export function writePolicy(dir: string, gateway: string, policy: HostPolicy): void {
  const file = policyFile(ensureStateDir(dir), gateway);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, `${JSON.stringify(parsePolicy(policy), null, 2)}\n`);
}

export function removePolicy(dir: string, gateway: string): void {
  fs.rmSync(policyFile(dir, gateway), { force: true });
}

function gatewaysWithPolicy(dir: string): string[] {
  try {
    return fs.readdirSync(path.join(dir, "policies"))
      .filter((name) => name.endsWith(".json") && isGatewayId(name.slice(0, -5)))
      .map((name) => name.slice(0, -5))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Every gateway's policy on this host. Throws {@link PolicyError} naming a file that cannot be read as one. */
export function readPolicies(dir: string): Map<string, HostPolicy> {
  const policies = new Map<string, HostPolicy>();
  for (const gateway of gatewaysWithPolicy(dir)) {
    const text = readIfThere(policyFile(dir, gateway));
    if (text === null) continue; // removed since it was listed
    try {
      policies.set(gateway, parsePolicy(JSON.parse(text)));
    } catch (error) {
      throw new PolicyError(`policies/${gateway}.json: ${(error as Error).message}`);
    }
  }
  return policies;
}

export function sessionEnvPath(dir: string): string {
  return path.join(dir, "session.env");
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The policies, or null when a file among them cannot be read as one. */
function readablePolicies(dir: string): Map<string, HostPolicy> | null {
  try {
    return readPolicies(dir);
  } catch (error) {
    if (error instanceof PolicyError) return null;
    throw error;
  }
}

/**
 * Writes `session.env` from the policies there are, or removes it with the last one. A policy that cannot
 * be read means no allowance, so that an old limit never outlives the policy that set it. The session
 * prelude sources it with `.`, so it is two plain `sh` assignments:
 * `session_cpus` (0 = no limit) and `bin_dir`, the folder that holds the host's command (may be empty).
 * Call it, and the policy change before it, inside one {@link withPoliciesLocked}.
 */
export function refreshSessionEnv(dir: string, cpus: number, binDir: string | null): void {
  const policies = readablePolicies(dir);
  if (policies?.size === 0) {
    fs.rmSync(sessionEnvPath(dir), { force: true });
    return;
  }
  replaceFile(
    sessionEnvPath(ensureStateDir(dir)),
    `session_cpus=${(policies && enforcedPolicy(policies, cpus)?.sessionCpus) ?? 0}\nbin_dir=${shellQuote(binDir ?? "")}\n`,
  );
}

function healthFile(dir: string): string {
  return path.join(dir, "health.json");
}

export function writeHostHealth(dir: string, health: HostHealth): void {
  replaceFile(healthFile(ensureStateDir(dir)), `${JSON.stringify(health)}\n`);
}

/** The last check's result; null when the host is unchecked. */
export function readHostHealth(dir: string): HostHealth | null {
  const text = readIfThere(healthFile(dir));
  if (text === null) return null;
  try {
    const health = JSON.parse(text) as HostHealth;
    return health.state === "ready" || health.state === "not-working" ? health : null;
  } catch {
    return null;
  }
}

/** Column of each {@link GrantRow} field. The type makes a field without one a compile error. */
export const GRANT_COLUMNS = {
  id: "id", seq: "seq", gateway: "gateway", session: "session", employee: "employee", todo: "todo",
  cwd: "cwd", command: "command", requestKey: "request_key", cpusAsked: "cpus_asked", cpus: "cpus",
  backend: "backend", state: "state", askedAt: "asked_at", seenAt: "seen_at", startedAt: "started_at",
  endedAt: "ended_at", exitCode: "exit_code", cpuMs: "cpu_ms", reason: "reason",
  callerPid: "caller_pid", callerStart: "caller_start", unit: "unit", bootId: "boot_id",
  revision: "revision",
} as const satisfies Record<keyof GrantRow, string>;

/** For `SELECT ${GRANT_SELECT} FROM grants`: rows come back as {@link GrantRow}. */
export const GRANT_SELECT = Object.entries(GRANT_COLUMNS)
  .map(([field, column]) => `${column} AS "${field}"`)
  .join(", ");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  gateway TEXT,
  session TEXT,
  employee TEXT,
  todo TEXT,
  cwd TEXT NOT NULL,
  command TEXT NOT NULL,
  request_key TEXT NOT NULL,
  cpus_asked INTEGER NOT NULL,
  cpus INTEGER,
  backend TEXT NOT NULL,
  state TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  exit_code INTEGER,
  cpu_ms INTEGER,
  reason TEXT,
  caller_pid INTEGER NOT NULL,
  caller_start TEXT NOT NULL,
  unit TEXT,
  boot_id TEXT,
  revision INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grants_state ON grants (state, seq);
CREATE INDEX IF NOT EXISTS idx_grants_revision ON grants (revision);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value NOT NULL)
`;

/** The host's queue. It is local to the host and never opened from another one. */
export function openGrantsDb(dir: string): Database.Database {
  const file = path.join(ensureStateDir(dir), "grants.db");
  // A home shared over the network would let two hosts open one WAL database, which corrupts it.
  assertLocalDatabasePath(file);
  const database = new Database(file);
  try {
    database.pragma("busy_timeout = 10000");
    runSqliteBusyRetry(() => database.pragma("journal_mode = WAL"));
    // The default leaves the newest commits in memory, and a power cut would take those grants out of the record.
    database.pragma("synchronous = FULL");
    database.transaction(() => {
      database.exec(SCHEMA);
      database.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('id', ?)").run(crypto.randomBytes(8).toString("hex"));
    }).immediate();
  } catch (error) {
    database.close();
    throw error;
  }
  return database;
}

/**
 * The next `seq` or `revision`. Counted apart from the rows, so it never falls when old rows are
 * dropped. Call it inside the transaction that writes the row.
 */
export function nextNumber(database: Database.Database, key: "seq" | "revision"): number {
  const row = database
    .prepare("INSERT INTO meta (key, value) VALUES (?, 1) ON CONFLICT (key) DO UPDATE SET value = value + 1 RETURNING value")
    .get(key) as { value: number };
  return row.value;
}

/** Where a reader of the queue has got to: `<database id>:<revision>`. */
export function currentCursor(database: Database.Database): string {
  const read = (key: string) => (database.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: unknown } | undefined)?.value;
  return `${read("id")}:${read("revision") ?? 0}`;
}

/** The revision `cursor` stands at in this database; 0, before every row, for one that is another database's. */
export function revisionOf(database: Database.Database, cursor: string): number {
  const [id, revision] = currentCursor(database).split(":");
  const [cursorId, seen] = cursor.split(":");
  return cursorId === id && /^\d+$/.test(seen ?? "") && Number(seen) <= Number(revision) ? Number(seen) : 0;
}
