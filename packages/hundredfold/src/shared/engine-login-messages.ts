import { rateLimitEngineLabel } from "./rateLimit.js";
import type { EngineLogin } from "./engine-logins.js";

/**
 * What the operator is told about an engine login, as text. Takes a login record
 * and says what is wrong, what it costs and the command that fixes it; reads no
 * state and sends nothing. Never carries credential material: a login record has none.
 */

function describeDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(Math.abs(ms) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/** "the Claude login `work` on build-host", naming engine, profile and host. */
export function describeLogin(login: EngineLogin): string {
  const label = rateLimitEngineLabel(login.engine);
  const account = login.account && login.account !== login.engine && login.account !== "default" ? ` \`${login.account}\`` : "";
  return `The ${label} login${account} on ${login.host}`;
}

/** The heads-up before a stated expiry — or the news that it has passed. */
export function loginExpiryWarning(login: EngineLogin, now: Date = new Date()): string {
  const expiresAt = login.expiresAt ? Date.parse(login.expiresAt) : now.getTime();
  const remaining = expiresAt - now.getTime();
  const label = rateLimitEngineLabel(login.engine);
  const when = remaining > 0 ? `expires in ${describeDuration(remaining)}` : `expired ${describeDuration(remaining)} ago and cannot be renewed by the CLI`;
  return `⚠️ ${describeLogin(login)} ${when}${login.expiresAt ? ` (${login.expiresAt})` : ""}.`
    + ` Renew it${remaining > 0 ? " before then" : " now"}: ${login.renew}, or every ${label} turn and cron job there will fail.`;
}

/**
 * The one message an outage of a login sends when it opens. `reason` is what a failed request said; without one
 * (a state read from the credentials, or from opencode's health record) the login's own detail sentence is the reason.
 */
export function loginOutageAlert(login: EngineLogin, reason?: string): string {
  const label = rateLimitEngineLabel(login.engine);
  const what = reason !== undefined
    ? `${login.state === "expired" ? "is not usable" : "was refused"}: ${reason.replace(/\.+$/, "")}.`
    : `— ${login.detail}`;
  return `🔐 ${describeLogin(login)} ${what}`
    + ` ${label} turns on that login will fail until it is renewed. Renew it: ${login.renew}. It is re-checked on each pass; one alert is sent per outage.`;
}
