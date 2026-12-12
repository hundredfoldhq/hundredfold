import { logger } from "../shared/logger.js";
import { redactText } from "../shared/redact.js";
import { loadConfig } from "../shared/config.js";
import { engineAvailable } from "../shared/models.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import { configuredEngineNames } from "../shared/engine-limits-configured.js";
import { rosterClaudeAccounts, rosterEmployees } from "../shared/engine-limits-accounts.js";
import {
  activeClaudeAuthOutage,
  claimClaudeAuthAlert,
  claimLoginExpiryWarning,
  markClaudeAuthAlerted,
  noteClaudeAuthFailure,
  noteClaudeAuthOk,
  noteClaudeAuthSkipped,
  releaseClaudeAuthAlert,
  releaseLoginExpiryWarning,
} from "../shared/claude-auth-outage.js";
import {
  claudeOutageScope,
  collectEngineLogins,
  isLoginRefusal,
  localCodexFingerprint,
  loginOutageScope,
  remoteLoginKey,
  type EngineLogin,
} from "../shared/engine-logins.js";
import { loginExpiryWarning, loginOutageAlert } from "../shared/engine-login-messages.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import { notifyOperatorChannel } from "./callbacks.js";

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
 * outage for it, just as the Claude path stays quiet about an expiry told here. A host that
 * did not answer is `unknown`, and unknown is never announced.
 */

function tell(message: string, onResult?: (sent: boolean) => void): void {
  try {
    notifyOperatorChannel(message, onResult, "claudeAuth");
  } catch (err) {
    logger.warn(`Login alert not sent: ${err instanceof Error ? err.message : String(err)}`);
    onResult?.(false);
  }
}

function announceExpiry(login: EngineLogin, now: Date): void {
  const expiresAt = login.expiresAt ? Date.parse(login.expiresAt) : NaN;
  if (!Number.isFinite(expiresAt) || !claimLoginExpiryWarning(login.key, expiresAt)) return;
  const message = loginExpiryWarning(login, now);
  logger.warn(message);
  // One warning per expiry: if it did not land, hand it back so the next pass tries again.
  tell(message, (sent) => { if (!sent) releaseLoginExpiryWarning(login.key, expiresAt); });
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

/**
 * A stated expiry inside the window, or past: said once per expiry date. For Claude, a login whose outage the Claude
 * path already holds open (it has told, or is about to tell, the operator) is marked told and not announced again.
 */
function considerExpiry(login: EngineLogin, now: Date, claudeScopes: ClaudeScopes): void {
  if ((login.state !== "expiring" && login.state !== "expired") || login.expiresAt === undefined) return;
  const claudeScope = login.engine === "claude" ? claudeScopes.get(login.key) : undefined;
  if (login.state === "expired" && claudeScope !== undefined && activeClaudeAuthOutage(claudeScope)) {
    claimLoginExpiryWarning(login.key, Date.parse(login.expiresAt));
    return;
  }
  announceExpiry(login, now);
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

/** The engines this instance uses and can run: no one is warned about a login nothing reads. */
function watchedEngines(config: HundredfoldConfig, employees: Iterable<Employee>): string[] {
  return [...configuredEngineNames(config, employees)].filter((name) => {
    try {
      return engineAvailable(config, name as Parameters<typeof engineAvailable>[1]);
    } catch {
      return false;
    }
  });
}

/** One pass. Called from the periodic engine-health tick; never throws. */
export async function checkEngineLogins(config: HundredfoldConfig = loadConfig(), now: Date = new Date()): Promise<EngineLogin[]> {
  try {
    const employees = [...rosterEmployees()];
    const engines = watchedEngines(config, employees);
    const claudeAccounts = engines.includes("claude") ? rosterClaudeAccounts(config) : [];
    const claudeScopes: ClaudeScopes = new Map(claudeAccounts.map((account) => [account.key, claudeOutageScope(account)]));
    const logins = await collectEngineLogins(config, engines, { now, employees, claudeAccounts });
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
