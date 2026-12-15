import fs from "node:fs";
import path from "node:path";
import { HUNDREDFOLD_HOME } from "./paths.js";

/**
 * Where a Claude authentication outage is written down, and nothing else.
 *
 * One small JSON file under $HUNDREDFOLD_HOME/tmp, split from the policy that reads
 * it so the record and the rules about it can be read apart. Why a file at
 * all: an outage outlives gateway restarts (the one that prompted this ran six
 * hours across a `hundredfold restart`), and re-alerting after every restart is the
 * spam the debounce exists to prevent.
 */

export interface ClaudeAuthOutage {
  /** ISO. First failure of this outage. */
  since: string;
  /** Turns that reached Claude Code and came back `authentication_failed`. */
  failures: number;
  /** Launches preflight refused because the credentials already proved dead. */
  skipped: number;
  lastFailureAt: string;
  lastReason: string;
  /** The on-disk pair that failed. A launch on a DIFFERENT pair is worth trying. */
  credentialFingerprint?: string;
  /** ISO. When the operator was told. Absent means the alert could not be sent. */
  alertedAt?: string;
  /** ISO. A caller has taken the alert and the send is in flight — stamped
   *  BEFORE it starts, because several turns can fail inside one request.
   *  Cleared again if the alert does not land. */
  alertClaimedAt?: string;
  /** Opened while the login was past an expiry the operator had already been told about (unix ms): its alert was
   *  that warning, so none was sent. The login watch closes it quietly once the login has moved off that expiry. */
  quietForExpiry?: number;
  /** The operator says they have signed in: let launches through to find out, whatever this outage holds against the
   *  credentials. The next refusal drops it. */
  recheck?: true;
}

export interface OutageStore {
  outages: Record<string, ClaudeAuthOutage>;
  /** The `refreshTokenExpiresAt` the operator was last warned about, for the gateway's default Claude login. */
  refreshExpiryWarnedFor?: number;
  /** The expiry (unix ms) the operator was last warned about, per login key, for every other login. A new login
   *  moves its expiry, so the next expiry warns again. */
  loginExpiryWarnedFor?: Record<string, number>;
  /** Per login key (the default Claude login included): the expiry (unix ms) the operator has been told is now PAST.
   *  Separate from the heads-up above: a login warned 48 h ahead is told again, once, when the date actually passes. */
  loginExpiredToldFor?: Record<string, number>;
  /** Per Claude outage scope: the stated expiry (unix ms) that scope's login is past and that the operator has been
   *  told about. Written by the login watch, read when a turn on that scope fails. */
  expiryToldFor?: Record<string, number>;
}

const STATE_PATH = path.join(HUNDREDFOLD_HOME, "tmp", "claude-auth-outage.json");

function parseOutages(raw: unknown): Record<string, ClaudeAuthOutage> {
  const outages: Record<string, ClaudeAuthOutage> = {};
  if (!raw || typeof raw !== "object") return outages;
  for (const [scope, record] of Object.entries(raw as Record<string, ClaudeAuthOutage | null>)) {
    if (record && typeof record === "object" && typeof record.since === "string") outages[scope] = record;
  }
  return outages;
}

function parseWarnings(raw: unknown): Record<string, number> {
  const warnings: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return warnings;
  for (const [key, at] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof at === "number" && Number.isFinite(at)) warnings[key] = at;
  }
  return warnings;
}

export function readStore(): OutageStore {
  try {
    if (!fs.existsSync(STATE_PATH)) return { outages: {} };
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, "utf-8")) as Partial<OutageStore> | null;
    if (!parsed || typeof parsed !== "object") return { outages: {} };
    const warned = parsed.refreshExpiryWarnedFor;
    const perLogin = parseWarnings(parsed.loginExpiryWarnedFor);
    const told = parseWarnings(parsed.expiryToldFor);
    const expired = parseWarnings(parsed.loginExpiredToldFor);
    return {
      outages: parseOutages(parsed.outages),
      ...(typeof warned === "number" ? { refreshExpiryWarnedFor: warned } : {}),
      ...(Object.keys(perLogin).length > 0 ? { loginExpiryWarnedFor: perLogin } : {}),
      ...(Object.keys(told).length > 0 ? { expiryToldFor: told } : {}),
      ...(Object.keys(expired).length > 0 ? { loginExpiredToldFor: expired } : {}),
    };
  } catch {
    return { outages: {} };
  }
}

export function writeStore(store: OutageStore): void {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    const tmp = `${STATE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf-8");
    fs.renameSync(tmp, STATE_PATH);
  } catch {
    // Advisory state: losing it costs at most one duplicate alert.
  }
}
