import { logger } from "../shared/logger.js";
import { redactText } from "../shared/redact.js";
import { loadConfig } from "../shared/config.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import { configuredEngineNames, shownEngineNames } from "../shared/engine-limits-configured.js";
import { rosterClaudeAccounts, rosterEmployees } from "../shared/engine-limits-accounts.js";
import {
  activeClaudeAuthOutage,
  claimClaudeAuthAlert,
  claimLoginExpiredNotice,
  claimLoginExpiryWarning,
  clearClaudeExpiryTold,
  isLoginExpiredTold,
  markClaudeAuthAlerted,
  noteClaudeExpiryTold,
  noteClaudeAuthFailure,
  noteClaudeAuthOk,
  noteClaudeAuthSkipped,
  releaseClaudeAuthAlert,
  releaseLoginExpiredNotice,
  releaseLoginExpiryWarning,
} from "../shared/claude-auth-outage.js";
import {
  claudeOutageScope,
  collectEngineLogins,
  installedEngineNames,
  isLoginRefusal,
  localCodexFingerprint,
  loginOutageScope,
  remoteLoginKey,
  type EngineLogin,
} from "../shared/engine-logins.js";
import { loginExpiryWarning, loginOutageAlert } from "../shared/engine-login-messages.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import { notifyOperatorChannel } from "./callbacks.js";
import { clearClaudeLoginHealth } from "./claude-auth-watch.js";

/**
 * The gateway's look at every engine login, and the one place that tells the operator.
 *
 * A pass reads each login (shared/engine-logins.ts: files, the credential table, ssh for
 * remote hosts; no turn, no refresh) and speaks at most once per fact:
 *
 * - a stated expiry inside the warning window, or already past, is announced once per
 *   expiry date, so a new login (which moves the date) re-arms it;
 * - a login that is unusable or was refused opens an outage in the Claude auth ledger,
 *   under `login:<key>`, and is announced once per outage; it closes when the login
 *   recovers (a turn on it succeeds, or the credentials changed), and the next failure
 *   announces again.
 *
 * Claude's own outages (a refused or signed-out login) are announced by the Claude outage
 * path as they always were; this pass shows them and does not say them twice. From a Claude
 * login it announces only the stated expiry, and not again once the Claude path holds an
 * outage for it. The other way round, it records each Claude login past a told expiry under
 * its outage scope, so a turn refused on that login (any profile, local or remote) opens a
 * quiet outage instead of a second message. A host that did not answer is `unknown`, and
 * unknown is never announced.
 */

function tell(message: string, onResult?: (sent: boolean) => void): void {
  try {
    notifyOperatorChannel(message, onResult, "claudeAuth");
  } catch (err) {
    logger.warn(`Login alert not sent: ${err instanceof Error ? err.message : String(err)}`);
    onResult?.(false);
  }
}

/** The heads-up: a stated expiry inside the window, said once per expiry date. */
function announceExpiring(login: EngineLogin, expiresAt: number, now: Date): void {
  if (!claimLoginExpiryWarning(login.key, expiresAt)) return;
  const message = loginExpiryWarning(login, now);
  logger.warn(message);
  // One warning per expiry: if it did not land, hand it back so the next pass tries again.
  tell(message, (sent) => { if (!sent) releaseLoginExpiryWarning(login.key, expiresAt); });
}

/** The date has passed: said once per expiry date, whether or not a heads-up went before it. */
function announceExpired(login: EngineLogin, expiresAt: number, now: Date, claudeScope: string | undefined): void {
  if (!claimLoginExpiredNotice(login.key, expiresAt)) return;
  const message = loginExpiryWarning(login, now);
  logger.warn(message);
  // If it did not land, hand it back so the next pass tries again, and let a refused turn speak meanwhile.
  tell(message, (sent) => {
    if (sent) return;
    releaseLoginExpiredNotice(login.key, expiresAt);
    if (claudeScope !== undefined) clearClaudeExpiryTold(claudeScope, expiresAt);
  });
}

/** Open the login's outage if none is open, and send its one alert. `reason` is what a failed request said, when one did. */
function announceOutage(login: EngineLogin, reason: string | undefined, now: Date): void {
  const scope = loginOutageScope(login.key);
  noteClaudeAuthSkipped(scope, reason ?? login.detail, undefined, now);
  if (!claimClaudeAuthAlert(scope, now)) return;
  logger.error(`${login.engine} login ${login.key} is down: ${reason ?? login.detail} — alerting the operator`);
  tell(loginOutageAlert(login, reason), (sent) => (sent ? markClaudeAuthAlerted(scope, now) : releaseClaudeAuthAlert(scope)));
}

/** What the watcher knows about where the Claude ledger keeps each Claude login. */
type ClaudeScopes = ReadonlyMap<string, string>;

/** Whether the Claude path has told the operator about this scope's open outage, is telling them now, or has not. */
function claudeOutageTold(claudeScope: string | undefined): "told" | "in-flight" | "untold" {
  const outage = claudeScope === undefined ? undefined : activeClaudeAuthOutage(claudeScope);
  // A quiet outage was "told" by this watcher's own expired message, which may not have landed: its claim, not this
  // outage, says whether it still needs saying.
  if (outage?.quietForExpiry !== undefined) return "untold";
  if (outage?.alertedAt) return "told";
  return outage?.alertClaimedAt ? "in-flight" : "untold";
}

/**
 * A stated expiry inside the window gets its heads-up; one already past gets its own "has expired" message, even after
 * a heads-up for the same date. For Claude, a login whose outage the Claude path has already told the operator about is
 * marked told and not announced again; one whose outage alert never landed is announced here.
 */
function considerExpiry(login: EngineLogin, now: Date, claudeScopes: ClaudeScopes): void {
  if ((login.state !== "expiring" && login.state !== "expired") || login.expiresAt === undefined) return;
  const expiresAt = Date.parse(login.expiresAt);
  if (!Number.isFinite(expiresAt)) return;
  if (login.state === "expiring") {
    announceExpiring(login, expiresAt, now);
    return;
  }
  const claudeScope = login.engine === "claude" ? claudeScopes.get(login.key) : undefined;
  const told = claudeOutageTold(claudeScope);
  // The Claude path told the operator this login is down: that was the news, so take the claim without a message.
  if (told === "told") claimLoginExpiredNotice(login.key, expiresAt);
  // Open but never told (its alert did not land), or no outage at all: say it here. In flight: the next pass decides.
  else if (told === "untold") announceExpired(login, expiresAt, now, claudeScope);
}

/** Whether the login's own credentials say it is signed in, whatever a refused request has recorded against it. */
function readsSignedIn(login: EngineLogin): boolean {
  const read = login.stored ?? login.state;
  return read === "ok" || read === "expiring";
}

/**
 * Keep the Claude ledger's view of a told expiry in step with the login, so a turn refused on a login already
 * announced as expired stays quiet (claude-auth-watch.ts), whichever Claude login it is. A login past a dated expiry
 * the operator has been told about (or is being told about now) is recorded under its outage scope. A login read in
 * any other state has moved off it: the record goes, and an outage kept quiet on the strength of it closes, so the
 * next refusal on the new login is announced. A host that did not answer changes nothing.
 */
function trackClaudeExpiry(login: EngineLogin, claudeScope: string, now: Date): void {
  if (login.state === "unknown") return;
  const expiresAt = login.expiresAt ? Date.parse(login.expiresAt) : NaN;
  if (login.state === "expired" && Number.isFinite(expiresAt) && isLoginExpiredTold(login.key, expiresAt)) {
    noteClaudeExpiryTold(claudeScope, expiresAt);
    return;
  }
  clearClaudeExpiryTold(claudeScope);
  if (activeClaudeAuthOutage(claudeScope)?.quietForExpiry !== undefined) {
    noteClaudeAuthOk(claudeScope);
    // A login with time left on it, where an expired one was: someone signed in again.
    if (readsSignedIn(login)) clearClaudeLoginHealth(claudeScope, now);
    logger.info(`Claude login ${login.key} has moved off the expiry its outage was kept quiet for; the next refusal alerts`);
  }
}

/**
 * A login that is down with no date to warn about: a request on it was refused (Claude's own outage path says that
 * for Claude), or it is signed out (Claude's launch path says that too, the first time something runs on it).
 */
function outageOf(login: EngineLogin): { reason?: string } | undefined {
  if (login.engine === "claude") return undefined;
  if (login.state === "refused") return { reason: activeClaudeAuthOutage(loginOutageScope(login.key))?.lastReason };
  return login.state === "expired" && !login.expiresAt ? {} : undefined;
}

function considerLogin(login: EngineLogin, now: Date, claudeScopes: ClaudeScopes): void {
  considerExpiry(login, now, claudeScopes);
  const claudeScope = login.engine === "claude" ? claudeScopes.get(login.key) : undefined;
  if (claudeScope !== undefined) trackClaudeExpiry(login, claudeScope, now);
  const outage = outageOf(login);
  if (outage) {
    announceOutage(login, outage.reason, now);
    return;
  }
  const scope = loginOutageScope(login.key);
  if ((login.state === "ok" || login.state === "expiring") && activeClaudeAuthOutage(scope)) {
    // The login works again (a successful turn closes it too; this is the credentials changing under it).
    noteClaudeAuthOk(scope);
    logger.info(`${login.engine} login ${login.key} is usable again`);
  }
}

/** One pass. Called from the periodic engine-health tick; never throws. */
export async function checkEngineLogins(config: HundredfoldConfig = loadConfig(), now: Date = new Date()): Promise<EngineLogin[]> {
  try {
    const employees = [...rosterEmployees()];
    const engines = [...configuredEngineNames(config, employees)];
    const claudeAccounts = engines.includes("claude") ? rosterClaudeAccounts(config) : [];
    const claudeScopes: ClaudeScopes = new Map(claudeAccounts.map((account) => [account.key, claudeOutageScope(account)]));
    const read = await collectEngineLogins(config, engines, { now, employees, claudeAccounts });
    // Only an engine that is installed, and in use or signed in: no one is warned about a login nothing reads.
    const installed = installedEngineNames(config, engines, employees, claudeAccounts);
    const shown = shownEngineNames(config, employees, { installed, logins: read });
    const logins = read.filter((login) => shown.has(login.engine));
    for (const login of logins) {
      try {
        considerLogin(login, now, claudeScopes);
      } catch (err) {
        logger.warn(`Login check failed for ${login.key}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return logins;
  } catch (err) {
    logger.warn(`Login check failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/** The login a turn on `engine` ran under: the host's own, or the remote host's the employee runs on. */
function turnLogin(engine: string, employee: Employee | undefined, now: Date): EngineLogin {
  const remote = employee && isRemoteTarget(employee) ? employee : undefined;
  const key = remote ? remoteLoginKey(engine, sshDestination(remote)) : engine;
  return {
    key, engine, account: engine, host: remote ? remote.remoteHost : "the gateway host", location: remote ? "remote" : "local",
    auth: "unknown", state: "refused", checkedAt: now.toISOString(), detail: "", renew: renewHint(engine, remote?.remoteHost),
  };
}

function renewHint(engine: string, remoteHost: string | undefined): string {
  const where = remoteHost ?? "the gateway host";
  return engine === "codex" ? `run \`codex login\` on ${where}` : `sign ${engine} in again on ${where}`;
}

/** The login's outage, opened by a refused turn: one alert per outage, none while it is open. */
function refuseLogin(login: EngineLogin, error: string, now: Date): void {
  const scope = loginOutageScope(login.key);
  const reason = redactText(error).replace(/\s+/g, " ").slice(0, 200);
  const fingerprint = login.location === "local" && login.engine === "codex" ? localCodexFingerprint() : undefined;
  noteClaudeAuthFailure(scope, reason, fingerprint, now);
  if (!claimClaudeAuthAlert(scope, now)) return;
  logger.error(`${login.engine} login ${login.key} was refused: ${reason} — alerting the operator`);
  tell(loginOutageAlert({ ...login, detail: reason }, reason), (sent) => (sent ? markClaudeAuthAlerted(scope, now) : releaseClaudeAuthAlert(scope)));
}

/**
 * A turn on an engine other than Claude (whose outages have their own path) or opencode (whose
 * refusals arrive through its health records) ended. A refusal of the login opens that login's
 * outage and sends the one alert; a turn that authenticated closes it.
 */
export function observeEngineLoginOutcome(
  engine: string, employee: Employee | undefined, error: string | null | undefined, now: Date = new Date(),
): void {
  if (engine === "claude" || engine === "opencode") return;
  try {
    const login = turnLogin(engine, employee, now);
    if (isLoginRefusal(error)) {
      refuseLogin(login, String(error), now);
    } else if (!error && noteClaudeAuthOk(loginOutageScope(login.key))) {
      logger.info(`${engine} login ${login.key} authenticated again`);
    }
  } catch (err) {
    logger.warn(`Login observation failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
