/**
 * The gateway's record of each host's grants and CPU load (contracts/gateway.md, "Tables"). The host's queue is the
 * truth while it lasts; this keeps 30 days of it, and only what the pages show.
 */
import type { Database } from "better-sqlite3";
import type { GrantRow, HostLoad } from "./types.js";

export type StoredGrant = Omit<GrantRow, "requestKey" | "seenAt" | "callerPid" | "callerStart" | "unit" | "bootId" | "revision"> & {
  host: string;
};

export interface LoadSample {
  host: string;
  atMs: number;
  cpus: number;
  grantsMs: number;
  sessionsMs: number;
  containersMs: number | null;
  otherMs: number;
  intervalMs: number;
  /** Null where the host does not report it. */
  waiting: number | null;
}

const DAY_MS = 86_400_000;
export const KEPT_MS = 30 * DAY_MS;
const PRUNE_EVERY_MS = 3_600_000;
const OPEN = "('queued', 'running')";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS work_grants (
  host TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  gateway TEXT,
  session TEXT,
  employee TEXT,
  todo TEXT,
  cwd TEXT NOT NULL,
  command TEXT NOT NULL,
  cpus_asked INTEGER NOT NULL,
  cpus INTEGER,
  backend TEXT NOT NULL,
  state TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  exit_code INTEGER,
  cpu_ms INTEGER,
  reason TEXT,
  UNIQUE (host, id)
);
CREATE INDEX IF NOT EXISTS idx_work_grants_asked ON work_grants (host, asked_at);
CREATE TABLE IF NOT EXISTS host_load (
  host TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  cpus INTEGER NOT NULL,
  grants_ms INTEGER NOT NULL,
  sessions_ms INTEGER NOT NULL,
  containers_ms INTEGER,
  other_ms INTEGER NOT NULL,
  interval_ms INTEGER NOT NULL,
  waiting REAL
);
CREATE INDEX IF NOT EXISTS idx_host_load ON host_load (host, at_ms);
`;

export function migrateWorkGrantsSchema(database: Database): void {
  database.exec(SCHEMA);
}

const COLUMNS = {
  host: "host", id: "id", seq: "seq", gateway: "gateway", session: "session", employee: "employee", todo: "todo",
  cwd: "cwd", command: "command", cpusAsked: "cpus_asked", cpus: "cpus", backend: "backend", state: "state",
  askedAt: "asked_at", startedAt: "started_at", endedAt: "ended_at", exitCode: "exit_code", cpuMs: "cpu_ms", reason: "reason",
} as const satisfies Record<keyof StoredGrant, string>;

const FIELDS = Object.keys(COLUMNS) as Array<keyof StoredGrant>;
const SELECT = `SELECT ${FIELDS.map((field) => `${COLUMNS[field]} AS "${field}"`).join(", ")} FROM work_grants`;

export function saveGrants(database: Database, host: string, rows: readonly GrantRow[]): void {
  const columns = FIELDS.map((field) => COLUMNS[field]);
  const insert = database.prepare(
    `INSERT OR REPLACE INTO work_grants (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  for (const row of rows) insert.run(...FIELDS.map((field) => (field === "host" ? host : row[field])));
}

export const openGrants = (database: Database, host: string): StoredGrant[] =>
  database.prepare(`${SELECT} WHERE host = ? AND state IN ${OPEN} ORDER BY seq`).all(host) as StoredGrant[];

export const findGrant = (database: Database, host: string, id: string): StoredGrant | undefined =>
  database.prepare(`${SELECT} WHERE host = ? AND id = ?`).get(host, id) as StoredGrant | undefined;

/**
 * Grants that overlap `[from, to)`. One still open is taken to have lasted until `seenUntil`, when the host was last
 * heard from: nothing is made up for the time since.
 */
export const overlappingGrants = (database: Database, host: string, window: { from: number; to: number; seenUntil: number }): StoredGrant[] =>
  database.prepare(`${SELECT} WHERE host = ? AND asked_at < ? AND COALESCE(ended_at, MAX(asked_at, ?)) >= ? ORDER BY seq`)
    .all(host, window.to, window.seenUntil, window.from) as StoredGrant[];

/** A host that lists all it has and leaves an open grant out no longer has it: it ended unseen. */
export function closeUnlisted(database: Database, host: string, listed: ReadonlySet<string>, at: number): void {
  const close = database.prepare("UPDATE work_grants SET state = 'lost', ended_at = ? WHERE host = ? AND id = ?");
  for (const { id } of openGrants(database, host)) if (!listed.has(id)) close.run(at, host, id);
}

/** Two and a half times the 30 s between calls: one missed call still counts, a longer stretch is a gap. */
const MAX_SAMPLE_MS = 75_000;

/**
 * A host measures from its previous sample, however old, so the first answer after an idle night covers the night. Kept
 * as a point it would pass for the load of that moment and swamp the step it falls in. The first one ever covers nothing.
 */
export function saveLoad(database: Database, host: string, load: HostLoad): void {
  if (load.intervalMs > 0 && load.intervalMs <= MAX_SAMPLE_MS) insertLoad(database, host, load);
}

function insertLoad(database: Database, host: string, load: HostLoad): void {
  const { grants, sessions, containers, other } = load.usedMs;
  database.prepare(
    "INSERT INTO host_load (host, at_ms, cpus, grants_ms, sessions_ms, containers_ms, other_ms, interval_ms, waiting) "
    + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(host, load.at, load.cpus, grants, sessions, containers, other, load.intervalMs, load.waiting);
}

const SAMPLE = 'SELECT host, at_ms AS "atMs", cpus, grants_ms AS "grantsMs", sessions_ms AS "sessionsMs", '
  + 'containers_ms AS "containersMs", other_ms AS "otherMs", interval_ms AS "intervalMs", waiting FROM host_load';

export const latestLoad = (database: Database, host: string): LoadSample | undefined =>
  database.prepare(`${SAMPLE} WHERE host = ? ORDER BY at_ms DESC LIMIT 1`).get(host) as LoadSample | undefined;

export const loadBetween = (database: Database, host: string, from: number, to: number): LoadSample[] =>
  database.prepare(`${SAMPLE} WHERE host = ? AND at_ms >= ? AND at_ms < ? ORDER BY at_ms`).all(host, from, to) as LoadSample[];

/** Older than a day, the samples of one minute become one. */
function compactLoad(database: Database, cutoff: number): void {
  // Whole minutes only: a minute is replaced as one, so a later sample of it must not be there to be removed with it.
  const before = Math.floor(cutoff / 60_000) * 60_000;
  const merged = database.prepare(
    "SELECT host, at_ms / 60000 AS minute, MAX(at_ms) AS atMs, MAX(cpus) AS cpus, SUM(grants_ms) AS grantsMs, "
    + "SUM(sessions_ms) AS sessionsMs, SUM(containers_ms) AS containersMs, SUM(other_ms) AS otherMs, SUM(interval_ms) AS intervalMs, "
    + "SUM(waiting * interval_ms) / SUM(CASE WHEN waiting IS NOT NULL THEN interval_ms END) AS waiting "
    + "FROM host_load WHERE at_ms < ? GROUP BY host, minute HAVING COUNT(*) > 1",
  ).all(before) as Array<LoadSample & { minute: number }>;
  const remove = database.prepare("DELETE FROM host_load WHERE host = ? AND at_ms >= ? AND at_ms < ?");
  for (const row of merged) {
    remove.run(row.host, row.minute * 60_000, (row.minute + 1) * 60_000);
    insertLoad(database, row.host, {
      at: row.atMs, cpus: row.cpus, intervalMs: row.intervalMs, waiting: row.waiting,
      usedMs: { grants: row.grantsMs, sessions: row.sessionsMs, containers: row.containersMs, other: row.otherMs },
    });
  }
}

const prunedAt = new WeakMap<Database, number>();

/** Run on write, at most once an hour. */
export function pruneWorkGrants(database: Database, now: number): void {
  if (now - (prunedAt.get(database) ?? -Infinity) < PRUNE_EVERY_MS) return;
  prunedAt.set(database, now);
  database.prepare("DELETE FROM work_grants WHERE COALESCE(ended_at, asked_at) < ?").run(now - KEPT_MS);
  database.prepare("DELETE FROM host_load WHERE at_ms < ?").run(now - KEPT_MS);
  compactLoad(database, now - DAY_MS);
}
