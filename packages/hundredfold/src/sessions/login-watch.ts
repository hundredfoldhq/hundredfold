import { logger } from "../shared/logger.js";
import { redactText } from "../shared/redact.js";
import { loadConfig } from "../shared/config.js";
import { engineAvailable } from "../shared/models.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import { configuredEngineNames } from "../shared/engine-limits-configured.js";
import { rosterEmployees } from "../shared/engine-limits-accounts.js";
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
 * Claude's own refusals are announced by the Claude outage path as they always were;
 * this pass shows them and does not say them twice. A host that did not answer is
 * `unknown`, and unknown is never announced.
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

/** Open the login's outage if none is open, and send its one alert. */
function announceOutage(login: EngineLogin, reason: string, now: Date, openedBy: "failure" | "refusal"): void {
  const scope = loginOutageScope(login.key);
  const note = (openedBy === "failure" ? noteClaudeAuthFailure : noteClaudeAuthSkipped)(scope, reason, undefined, now);
  if (!claimClaudeAuthAlert(scope, now)) return;
  logger.error(`${login.engine} login ${login.key} is down: ${reason} — alerting the operator`);
  tell(loginOutageAlert(login, note.outage.lastReason), (sent) => (sent ? markClaudeAuthAlerted(scope, now) : releaseClaudeAuthAlert(scope)));
}

/** A stated expiry inside the window, or past: said once per expiry date. */
function warnsOfExpiry(login: EngineLogin): boolean {
  return (login.state === "expiring" || login.state === "expired") && login.expiresAt !== undefined;
}

/** A login that is down with no date to warn about: refused (the engine's own outage path says it for Claude) or signed out. */
function outageReason(login: EngineLogin): string | undefined {
  if (login.state === "refused" && login.engine !== "claude") return activeClaudeAuthOutage(loginOutageScope(login.key))?.lastReason ?? login.detail;
  return login.state === "expired" && !login.expiresAt ? login.detail : undefined;
}

function considerLogin(login: EngineLogin, now: Date): void {
  if (warnsOfExpiry(login)) announceExpiry(login, now);
  const reason = outageReason(login);
  if (reason !== undefined) {
    announceOutage(login, reason, now, "refusal");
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
    const logins = await collectEngineLogins(config, watchedEngines(config, employees), { now, employees });
    for (const login of logins) {
      try {
        considerLogin(login, now);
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
