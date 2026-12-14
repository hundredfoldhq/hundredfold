/**
 * Runtime detection of a corrupted session registry.
 *
 * A registry whose file or wal-index has been clobbered fails every read, and the gateway would
 * otherwise go on answering 500 until someone noticed. This module remembers that it happened, tells
 * the operator, and lets `/api/status` say so.
 *
 * It only reports. Nothing here, and nothing reacting to it, may close, reopen, checkpoint or
 * integrity-check the database, or restart or exit the process: closing the last connection
 * checkpoints through the bad wal-index and can make the damage permanent. Recovery is manual, and
 * the fault clears only when the process restarts.
 */
import { notifyOperatorChannel } from "../sessions/operator-notification.js";
import { logger } from "./logger.js";

export const REGISTRY_ALERT_WINDOW_MS = 30 * 60_000;
/** How soon an alert that did not reach the operator may be tried again. */
export const REGISTRY_ALERT_RETRY_MS = 60_000;

const RUNBOOK = 'docs/remote-execution.md, section "Recovering a corrupted registry"';
// SQLITE_CORRUPT_VTAB is left out: it means a virtual table (the full-text search index) is out of
// step with its content, which a rebuild of that index repairs. Raising it as a damaged registry
// would tell the operator to kill and restart a gateway whose database is fine, and the restart
// would not repair the index.
const CORRUPTION_CODE = /^SQLITE_(NOTADB|CORRUPT(_(?!VTAB$)[A-Z]+)?)$/;
const CORRUPTION_MESSAGE = /file is not a database|database disk image is malformed/i;

export interface RegistryFault {
  since: string;
  lastSeen: string;
  count: number;
  /** SQLite's own words only: `/api/status` is public, so no path or wrapper text may reach it. */
  message: string;
}

let fault: RegistryFault | undefined;
let nextAlertAt = 0;

/** A damaged database file, as opposed to a busy, locked, read-only or full one. */
export function isDatabaseCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { code, message } = err as { code?: unknown; message?: unknown };
  if (typeof code === "string") return CORRUPTION_CODE.test(code);
  return typeof message === "string" && CORRUPTION_MESSAGE.test(message);
}

function describe(err: unknown): string {
  const { code, message } = err as { code?: string; message: string };
  return code ? `${code}: ${message}` : CORRUPTION_MESSAGE.exec(message)![0];
}

function alertOperator(message: string, now: number): void {
  if (now < nextAlertAt) return;
  // Claimed before sending: a send that fails on the registry itself reports back into here.
  nextAlertAt = now + REGISTRY_ALERT_WINDOW_MS;
  notifyOperatorChannel(
    `🛑 The session registry is failing (${message}). Stop the gateway with SIGKILL, not a graceful stop, then recover by hand: ${RUNBOOK}.`,
    (sent) => {
      if (!sent) nextAlertAt = now + REGISTRY_ALERT_RETRY_MS;
    },
    "registryFault",
  );
}

/**
 * Record `err` if it is database corruption; anything else is ignored, so a central catch can pass
 * every error through. Returns whether it was corruption.
 */
export function reportRegistryFault(err: unknown, where: string): boolean {
  if (!isDatabaseCorruptionError(err)) return false;
  const now = Date.now();
  const seenAt = new Date(now).toISOString();
  const message = describe(err);
  if (fault) {
    fault = { ...fault, lastSeen: seenAt, count: fault.count + 1, message };
  } else {
    fault = { since: seenAt, lastSeen: seenAt, count: 1, message };
    logger.error(
      `[registry] The session registry is corrupted or unreadable: ${message} (seen at ${where}). `
      + `Do NOT stop the gateway gracefully; kill it with SIGKILL and follow ${RUNBOOK}.`,
    );
  }
  alertOperator(message, now);
  return true;
}

export function registryFaultState(): RegistryFault | undefined {
  return fault;
}

export type DatabaseStatus = { status: "ok" } | ({ status: "fault"; error: string } & Omit<RegistryFault, "message">);

/**
 * The registry part of `/api/status`. `database` comes from memory alone. `readSessions` does query
 * the registry, so it is skipped once a fault is known, and its own corruption error is reported here
 * rather than turning the status answer into a 500.
 */
export function registryStatus<T>(readSessions: () => T): { status: "ok" | "degraded"; database: DatabaseStatus; sessions?: T } {
  let sessions: T | undefined;
  if (!fault) {
    try {
      sessions = readSessions();
    } catch (err) {
      if (!reportRegistryFault(err, "GET /api/status")) throw err;
    }
  }
  if (!fault) return { status: "ok", database: { status: "ok" }, sessions };
  const { message, ...seen } = fault;
  return { status: "degraded", database: { status: "fault", error: message, ...seen } };
}

export function __resetRegistryFaultForTest(): void {
  fault = undefined;
  nextAlertAt = 0;
}
