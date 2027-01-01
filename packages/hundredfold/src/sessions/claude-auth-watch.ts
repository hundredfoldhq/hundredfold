import os from "node:os";
import { logger } from "../shared/logger.js";
import { loadConfig } from "../shared/config.js";
import { isRemoteTarget, resolveRemoteClaudeConfigDir, sshDestination } from "../shared/remote-target.js";
import { resolveEmployeeClaudeProfile } from "../shared/claude-profile.js";
import { remoteClaudeOutageScope } from "../shared/claude-auth-scope.js";
import { clearSignedOutHealth, recordEngineUnavailable } from "../shared/engine-health.js";
import { ClaudeSignedOutError } from "../shared/login-refusal.js";
import { readClaudeCredentialStatus, type ClaudeCredentialStatus } from "../shared/claude-auth.js";
import {
  CLAUDE_AUTH_RECHECK_MS,
  LOCAL_CLAUDE_AUTH_SCOPE,
  activeClaudeAuthOutage,
  claimClaudeAuthAlert,
  claudeExpiryTold,
  DEFAULT_LOGIN_WARNING_KEY,
  isLoginExpiredTold,
  claudeLaunchBlocked,
  markClaudeAuthAlerted,
  noteClaudeAuthFailure,
  noteClaudeAuthOk,
  noteClaudeAuthSkipped,
  releaseClaudeAuthAlert,
  type AuthFailureNote,
  type ClaudeAuthOutage,
} from "../shared/claude-auth-outage.js";
import {
  claudeAuthFailureAlert,
  claudeAuthRecoveredNotice,
} from "../shared/claude-auth-messages.js";
import type { Employee, Session } from "../shared/types.js";
import { sessionClaudeProfile, withStandingRemoteAccount } from "./session-account.js";
import { notifyOperatorChannel } from "./callbacks.js";

/**
 * Where the Claude auth ledger meets the gateway: turns report what Claude Code
 * said about its login, preflight asks whether a launch is worth it, and the
 * background tick watches the one expiry that is predictable. All side effects
 * of an outage — the operator message, the engine-health record — happen here
 * and nowhere else, and none of them may throw into a turn.
 */

/** Errors Claude Code returns when the account, not the request, is refused. */
const CLAUDE_AUTH_FAILURE_RE = /\b(authentication_failed|oauth_org_not_allowed)\b/;

export function isClaudeAuthFailure(error: string | null | undefined): boolean {
  return typeof error === "string" && (CLAUDE_AUTH_FAILURE_RE.test(error) || error.includes(ClaudeSignedOutError.WORDS));
}

type ScopeSession = { transportMeta?: Session["transportMeta"]; claudeConfigDir?: string | null };

/** A session's Claude outage scope, and the local profile directory behind it when it is a named profile. */
interface ClaudeAuthTarget { scope: string; profileDir?: string }

/** The shared remote profile directory from config, read only for a remote employee that names none of its own. */
function sharedRemoteConfigDir(): Parameters<typeof resolveRemoteClaudeConfigDir>[1] {
  try {
    return loadConfig().remote;
  } catch {
    return undefined;
  }
}

function claudeAuthTarget(employee: Employee | undefined, session?: ScopeSession | null): ClaudeAuthTarget {
  // A local named profile is its own login on this host: `local:<profile key>` (FR-055). A
  // session moved onto another account runs on that account's login (FR-079).
  const profile = session && !isRemoteTarget(employee) ? sessionClaudeProfile(session, employee) : resolveEmployeeClaudeProfile(employee);
  if (profile) return { scope: `${LOCAL_CLAUDE_AUTH_SCOPE}:${profile.key}`, profileDir: profile.dir };
  if (!isRemoteTarget(employee)) return { scope: LOCAL_CLAUDE_AUTH_SCOPE };
  // A remote session on a remote account (a limit moved it there, or the balancer pinned it) runs on that account's login:
  // the directory is read off the same target the launch is built from, falling back to the shared one as the launch does.
  const target = withStandingRemoteAccount(
    { remoteHost: employee.remoteHost, ...(employee.remoteUser === undefined ? {} : { remoteUser: employee.remoteUser }), ...(employee.remoteClaudeConfigDir === undefined ? {} : { remoteClaudeConfigDir: employee.remoteClaudeConfigDir }) },
    session,
  );
  const own = typeof target.remoteClaudeConfigDir === "string" && target.remoteClaudeConfigDir.trim() !== "";
  const remoteDir = resolveRemoteClaudeConfigDir(target, own ? undefined : sharedRemoteConfigDir());
  return { scope: remoteClaudeOutageScope(sshDestination(target), remoteDir) };
}

/**
 * Which credentials a session's Claude launches use. A remote employee runs
 * `claude` on its own host with that host's login, so its failures are a
 * different outage from the gateway's — and one this host cannot inspect.
 * The login watch keys the same logins with `claudeOutageScope`; the two must agree.
 */
export function claudeAuthScope(employee: Employee | undefined, session?: ScopeSession | null): string {
  return claudeAuthTarget(employee, session).scope;
}

function hostname(): string {
  try {
    return os.hostname();
  } catch {
    return "the gateway host";
  }
}

/** Whether the operator can re-login from Telegram (`/auth claude`) instead of a shell. */
function telegramLoginAvailable(): boolean {
  try {
    return loadConfig().connectors?.telegram?.telegramAuth?.enabled === true;
  } catch {
    return false;
  }
}

function localStatus(): ClaudeCredentialStatus | undefined {
  try {
    return readClaudeCredentialStatus();
  } catch {
    return undefined;
  }
}

/**
 * Ask the operator channel; a failure to deliver is logged, never raised.
 * `onResult` sees whether the message landed — a synchronous throw counts as
 * not landing, so a caller holding a one-shot claim always gets to release it.
 */
function tell(message: string, onResult?: (sent: boolean) => void): void {
  try {
    notifyOperatorChannel(message, onResult, "claudeAuth");
  } catch (err) {
    logger.warn(`Claude auth alert not sent: ${err instanceof Error ? err.message : String(err)}`);
    onResult?.(false);
  }
}

/**
 * A Claude turn ended. An auth refusal opens (or extends) the outage for the
 * session's scope; a turn that authenticated closes it. Every other outcome —
 * rate limits, server errors, interruptions — says nothing about the login and
 * is ignored. `startedMs` is when the turn began: one that was already running
 * when the login was refused ran on the token it held, so it does not show the
 * login is back.
 */
export function observeClaudeTurnOutcome(
  employee: Employee | undefined, error: string | null | undefined, now: Date = new Date(), session?: { transportMeta?: Session["transportMeta"] }, startedMs?: number,
): void {
  try {
    const { scope, profileDir } = claudeAuthTarget(employee, session);
    if (isClaudeAuthFailure(error)) {
      reportClaudeAuthFailure(scope, error as string, now, profileDir);
    } else if (!error) {
      reportClaudeAuthOk(scope, now, startedMs);
    }
  } catch (err) {
    logger.warn(`Claude auth observation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Everything an outage event does beyond its ledger write: steer new sessions
 * off the engine, and get the one operator message out.
 *
 * Shared by the two ways an outage is learned — a launch that came back
 * refused, and a launch preflight would not make — because a disk verdict (no
 * credentials file, a refresh token past its own expiry) is refused from the
 * very first turn, so it is the ONLY evidence that outage will ever produce.
 * Alerting only from the failure path left those two states permanently
 * refused and permanently silent.
 */
interface ClaudeAuthOutageEvent {
  scope: string;
  note: AuthFailureNote;
  /** The credentials this host can read, when it is this host's login. */
  status: ClaudeCredentialStatus | undefined;
  reason: string;
  /** A launch that came back refused, or one preflight would not make. */
  kind: "failure" | "refusal";
  /** A named local profile's directory, to check a told expiry against. */
  profileDir?: string;
}

/** A named profile's credentials; undefined when unreadable. */
function profileStatus(profileDir: string): ClaudeCredentialStatus | undefined {
  try {
    return readClaudeCredentialStatus({ configDir: profileDir, env: {} });
  } catch {
    return undefined;
  }
}

/**
 * The expiry the operator has already been told this scope's login is past, when a refusal on it now is that same
 * fact; undefined otherwise. A login on this host is checked against its credentials, so a renewed one is never kept
 * quiet. A remote host's cannot be read here: its told expiry stands until the login watch reads the host again,
 * and that read closes the quiet outage when the login has moved, so the next refusal alerts.
 */
function expiryAlreadyTold(scope: string, status: ClaudeCredentialStatus | undefined, profileDir: string | undefined): number | undefined {
  if (scope === LOCAL_CLAUDE_AUTH_SCOPE) {
    // Told it has expired, not merely warned that it would: a heads-up is not the news that it stopped working.
    const told = status?.refreshExpiresAt;
    return told !== undefined && isLoginExpiredTold(DEFAULT_LOGIN_WARNING_KEY, told) ? told : undefined;
  }
  const told = claudeExpiryTold(scope);
  if (told === undefined) return undefined;
  // A named profile is read again: credentials still carrying the told (past) expiry are the same dead login.
  if (scope.startsWith(`${LOCAL_CLAUDE_AUTH_SCOPE}:`)) return profileDir && profileStatus(profileDir)?.refreshExpiresAt === told ? told : undefined;
  return told;
}

function raiseClaudeAuthOutage({ scope, note, status, reason, kind, profileDir }: ClaudeAuthOutageEvent, now: Date): void {
  const namedProfileKey = scope.startsWith(`${LOCAL_CLAUDE_AUTH_SCOPE}:`) ? scope.slice(LOCAL_CLAUDE_AUTH_SCOPE.length + 1) : undefined;
  if (namedProfileKey) {
    // That profile's own account record: the default account's sessions are unaffected.
    recordEngineUnavailable(`claude:${namedProfileKey}`, "authentication failed — sign the Claude profile in again",
      Math.floor((now.getTime() + CLAUDE_AUTH_RECHECK_MS) / 1000), now, { host: hostname() });
  }
  if (scope === LOCAL_CLAUDE_AUTH_SCOPE) {
    // Advisory: new sessions prefer a healthy fallback engine while this
    // stands, and the dashboard shows why. Preflight, not this record, is
    // what actually refuses a launch. Re-stamped on a refusal too, so the
    // record cannot lapse into "ok" while every launch is still being refused.
    // Stamped with the host, because THIS login is this machine's. A remote
    // employee signs Claude Code in on its own box, so a record that did not say
    // whose login had died would reroute its sessions too — off an engine that
    // was working, for a reason that was never about it.
    recordEngineUnavailable("claude", `authentication failed — run \`claude auth login\` on ${hostname()}`,
      Math.floor((now.getTime() + CLAUDE_AUTH_RECHECK_MS) / 1000), now, { host: hostname() });
  }
  if (!claimClaudeAuthAlert(scope, now)) {
    const tally = `${note.outage.failures} failed, ${note.outage.skipped} skipped since ${note.outage.since}`;
    if (kind === "failure") logger.warn(`Claude authentication still failing on ${scope} (${tally}): ${reason}`);
    else logger.debug(`Claude launch refused on ${scope} (${tally})`);
    return;
  }
  logger.error(`Claude authentication is down on ${scope}: ${reason} — alerting the operator`);
  // The login watch already told the operator this login expired; a second message about the same expiry is noise.
  const told = expiryAlreadyTold(scope, status, profileDir);
  if (told !== undefined) {
    logger.info(`Claude login on ${scope} is past an expiry the operator was already told about; no second alert`);
    markClaudeAuthAlerted(scope, now, told);
    return;
  }
  tell(
    claudeAuthFailureAlert(scope, note.outage, status, hostname(), { telegramLogin: telegramLoginAvailable() }),
    (sent) => (sent ? markClaudeAuthAlerted(scope, now) : releaseClaudeAuthAlert(scope)),
  );
}

function reportClaudeAuthFailure(scope: string, reason: string, now: Date, profileDir?: string): void {
  const status = scope === LOCAL_CLAUDE_AUTH_SCOPE ? localStatus() : undefined;
  // A named profile's pair is kept too, so a later sign-in on it can be told from the login that failed.
  const failed = status ?? (profileDir ? profileStatus(profileDir) : undefined);
  const note = noteClaudeAuthFailure(scope, reason, failed?.fingerprint, now);
  raiseClaudeAuthOutage({ scope, note, status, reason, kind: "failure", ...(profileDir ? { profileDir } : {}) }, now);
}

/**
 * Clear what engine health holds against this scope's login, now that it works. Left to lapse, the record would read as
 * "no longer known to be refused", and a session that left the login goes back early only on a positive clear. A remote
 * login has no such record. `startedMs`: when the turn that shows it began, if a turn does.
 */
export function clearClaudeLoginHealth(scope: string, now: Date = new Date(), startedMs?: number): void {
  if (scope === LOCAL_CLAUDE_AUTH_SCOPE) clearSignedOutHealth("claude", hostname(), now, startedMs);
  else if (scope.startsWith(`${LOCAL_CLAUDE_AUTH_SCOPE}:`)) clearSignedOutHealth(`claude:${scope.slice(LOCAL_CLAUDE_AUTH_SCOPE.length + 1)}`, hostname(), now, startedMs);
}

/** A launch on this scope authenticated: clear its health record and close its outage, if one is open, and say so once. */
export function reportClaudeAuthOk(scope: string, now: Date = new Date(), startedMs?: number): void {
  clearClaudeLoginHealth(scope, now, startedMs);
  const closed = noteClaudeAuthOk(scope);
  if (!closed) return;
  const host = hostname();
  logger.info(`Claude authentication recovered on ${scope} after ${closed.failures} failure(s) since ${closed.since}`);
  tell(claudeAuthRecoveredNotice(scope, closed, host, now));
}

/** A live access token on a pair other than the one that failed: someone logged in. */
function loggedInSince(outage: ClaudeAuthOutage | undefined, status: ClaudeCredentialStatus): boolean {
  return outage !== undefined && status.state === "ok" && Boolean(status.fingerprint)
    && outage.credentialFingerprint !== status.fingerprint;
}

/** The credentials on this host a session's Claude turns run on; undefined for a remote login, which cannot be read here. */
function statusHere({ scope, profileDir }: ClaudeAuthTarget): ClaudeCredentialStatus | undefined {
  if (profileDir) return profileStatus(profileDir);
  return scope === LOCAL_CLAUDE_AUTH_SCOPE ? localStatus() : undefined;
}

/** What {@link claudePairOnDisk} answers for a login with no credentials to read. */
const NO_PAIR = "none";

/**
 * Which credential pair (its stated expiries, never a secret) the login `session` runs on has on disk. Kept by a session
 * that leaves the login refused, to tell a later sign-in by. Undefined for a login that cannot be read here.
 */
export function claudePairOnDisk(employee: Employee | undefined, session: ScopeSession): string | undefined {
  try {
    const status = statusHere(claudeAuthTarget(employee, session));
    return status && (status.fingerprint ?? NO_PAIR);
  } catch (err) {
    logger.warn(`Claude login not read: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/**
 * Whether someone has signed in again on the login `session` runs on since it was refused on `refusedPair`: a live pair,
 * and not one an open outage has seen refused since. Reported when so. The session's own pair is what it is judged by,
 * as the outage may have closed meanwhile, and a profile with no login at all never opens one.
 */
export function claudeSignedInAgain(employee: Employee | undefined, session: ScopeSession, refusedPair: string, now: Date = new Date()): boolean {
  try {
    const target = claudeAuthTarget(employee, session);
    const status = statusHere(target);
    if (status?.state !== "ok" || !status.fingerprint || status.fingerprint === refusedPair) return false;
    const outage = activeClaudeAuthOutage(target.scope);
    if (outage && !loggedInSince(outage, status)) return false;
    reportClaudeAuthOk(target.scope, now);
    return true;
  } catch (err) {
    logger.warn(`Claude sign-in check skipped: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * Preflight: why a local Claude launch should not be attempted, or undefined.
 *
 * Also the earliest point recovery can be seen: a live access token on a pair
 * different from the one that failed means someone logged in, and that closes
 * the outage before the turn even runs.
 */
export function refuseClaudeLaunch(
  employee: Employee | undefined, now: Date = new Date(), session?: { transportMeta?: Session["transportMeta"] },
): string | undefined {
  try {
    const scope = claudeAuthScope(employee, session);
    if (scope !== LOCAL_CLAUDE_AUTH_SCOPE) return undefined;
    const status = localStatus();
    if (!status) return undefined;
    if (loggedInSince(activeClaudeAuthOutage(scope), status)) {
      reportClaudeAuthOk(scope, now);
      return undefined;
    }
    const blocked = claudeLaunchBlocked(status, scope, hostname(), now);
    // A refusal is evidence in its own right, not just a tally on someone
    // else's outage: when the disk condemns the login outright no launch ever
    // reaches Claude Code, so this is what opens the outage and alerts.
    if (blocked) {
      const note = noteClaudeAuthSkipped(scope, blocked, status.fingerprint, now);
      raiseClaudeAuthOutage({ scope, note, status, reason: blocked, kind: "refusal" }, now);
    }
    return blocked;
  } catch (err) {
    logger.warn(`Claude auth preflight skipped: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/**
 * Discovery reached the Anthropic API with the token on disk. That is proof
 * the ACCESS token works, which closes an outage only if the pair has changed
 * since it failed — the same pair cannot have both failed a launch and passed
 * a catalog GET, so an unchanged fingerprint means the failure was not about
 * the token at all (an org refusal, say) and the outage stands.
 */
export function observeClaudeCredentialsValid(now: Date = new Date()): void {
  try {
    const outage = activeClaudeAuthOutage(LOCAL_CLAUDE_AUTH_SCOPE);
    if (!outage) return;
    const status = localStatus();
    if (!status?.fingerprint || status.fingerprint === outage.credentialFingerprint) return;
    reportClaudeAuthOk(LOCAL_CLAUDE_AUTH_SCOPE, now);
  } catch (err) {
    logger.warn(`Claude auth observation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
