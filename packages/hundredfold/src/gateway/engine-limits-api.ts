import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import os from "node:os";
import { renewFor, type EngineLogin } from "../shared/engine-logins.js";
import { isKnownEngine } from "../shared/models.js";
import type { EngineLimitsResponse } from "../shared/types.js";
import type { ApiContext } from "./api.js";
import { engineLimitsFeed } from "./engine-limits-feed.js";
import { readJsonBody } from "./http-helpers.js";
import { loginRetries, type LoginRef, type LoginRetry } from "./login-retry.js";
import { stoppedSessionsByLogin, type StoppedSession } from "./login-retry-sessions.js";
import { orgRegistry } from "./org-registry.js";
import { badRequest, json, type ParsedRoute } from "./route-helpers.js";

/**
 * The Limits page (docs/engine-logins.md).
 *
 *   GET  /api/engine-limits               usage windows and logins, from what the limits feed holds; never waits for a
 *                                         CLI or an SSH host. `?engine=` asks for one engine, configured or not.
 *   POST /api/engine-limits/refresh       read everything again, cached readings included, and answer at once with
 *                                         what is held (operator only)
 *   POST /api/engine-limits/logins/retry  `{ key }`: read that login again and restart the sessions its sign-out
 *                                         stopped (operator only). Answers at once; the GET carries the run as it goes.
 */

/** A login with what it stopped, and the retry asked of it. */
export interface LoginRow extends EngineLogin {
  stopped?: StoppedSession[];
  retry?: LoginRetry;
}

/** The engine and machine a login key names. */
function refOf(key: string): LoginRef | undefined {
  const engine = /^[a-z]+/.exec(key)?.[0];
  if (engine === undefined || !isKnownEngine(engine)) return undefined;
  const at = key.indexOf("@");
  // `claude@<user>@<host>:<profile>`, `<engine>@<user>@<host>`: the host is what follows the last `@`.
  const host = at < 0 ? os.hostname() : key.slice(key.lastIndexOf("@") + 1).split(":")[0]!;
  return { key, engine, host };
}

/** A row for a login no reader lists (an account whose key is a variable, a credential that was removed), while it has stopped sessions or a retry to report. */
function unlistedRow({ key, engine, host }: LoginRef, stopped: StoppedSession[] | undefined): LoginRow {
  const account = /^opencode\/([^@]+)/.exec(key)?.[1] ?? engine;
  const last = stopped?.at(-1);
  return {
    key, engine, account, host, location: key.includes("@") ? "remote" : "local", auth: "unknown", renew: renewFor(engine, host),
    ...(last
      ? { state: "refused", checkedAt: last.stoppedAt, detail: "Sessions on this login were refused as signed out. Its credentials are not read." }
      : { state: "unknown", checkedAt: new Date().toISOString(), detail: "Its credentials are not read. It is flagged if a request is refused." }),
  };
}

/** What the sessions a login stopped say about it, where that is more than its reading does. */
function knownBySessions(login: EngineLogin, stopped: StoppedSession[]): Pick<LoginRow, "state" | "detail"> | undefined {
  // Read as a login nothing runs on; something does.
  if (login.state === "unknown" && login.stored === "expired") return { state: "expired", detail: "Not signed in." };
  const readable = login.state === "ok" || login.state === "expiring";
  const refusedSince = stopped.some((session) => session.stoppedAt > login.checkedAt);
  return readable && refusedSince ? { state: "refused", detail: "A session on it was refused as signed out since it was last read." } : undefined;
}

function decorated(login: EngineLogin, stopped: StoppedSession[] | undefined): LoginRow {
  const retry = loginRetries.report(login.key);
  return { ...login, ...(stopped ? { stopped, ...knownBySessions(login, stopped) } : {}), ...(retry ? { retry } : {}) };
}

/** The response with each login's stopped sessions and retry, and a row for any login that has either and is not listed. */
function withStoppedSessions(response: EngineLimitsResponse, context: ApiContext, engine: string | undefined): EngineLimitsResponse {
  const stopped = stoppedSessionsByLogin(context);
  const rows = (response.logins ?? []).map((login) => decorated(login, stopped.get(login.key)));
  const listed = new Set(rows.map((row) => row.key));
  const unlisted = [...new Set([...stopped.keys(), ...loginRetries.reported()])].flatMap((key) => {
    const ref = listed.has(key) ? undefined : refOf(key);
    // A host still being read may yet list it.
    if (!ref || (engine && ref.engine !== engine) || (key.includes("@") && response.loginsPending)) return [];
    return [decorated(unlistedRow(ref, stopped.get(key)), stopped.get(key))];
  });
  return { ...response, logins: [...rows, ...unlisted] };
}

/** The login a key names, when the page can show it. The page draws from every engine, or from the one it was asked for. */
function namedLogin(key: string, context: ApiContext): LoginRef | undefined {
  const ref = refOf(key);
  if (!ref) return undefined;
  const config = context.getConfig();
  const employees = orgRegistry(config);
  const row = [undefined, ref.engine]
    .flatMap((engine) => engineLimitsFeed.read(config, { engine, employees: employees.values() }).logins ?? [])
    .find((login) => login.key === key);
  if (row) return { ...ref, host: row.host };
  // One that stopped sessions may not be listed: no reader covers it, or its host is still being read.
  return stoppedSessionsByLogin(context).has(key) || loginRetries.report(key) ? ref : undefined;
}

async function handleRetry(req: HttpRequest, res: ServerResponse, context: ApiContext): Promise<void> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;
  const key = (parsed.body as { key?: unknown } | null)?.key;
  if (typeof key !== "string" || !key) return badRequest(res, "key must name a login");
  const login = namedLogin(key, context);
  if (!login) return json(res, { error: `no login "${key}"` }, 404);
  json(res, { key, retry: loginRetries.start(login, context) }, 202);
}

export async function handleEngineLimitsApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  const { method, pathname, url } = route;
  if (method === "POST" && pathname === "/api/engine-limits/logins/retry") return (await handleRetry(req, res, context), true);
  const read = method === "GET" && pathname === "/api/engine-limits";
  if (!read && !(method === "POST" && pathname === "/api/engine-limits/refresh")) return false;
  const engine = url.searchParams.get("engine") || undefined;
  const config = context.getConfig();
  const options = { engine, employees: orgRegistry(config).values() };
  json(res, withStoppedSessions(read ? engineLimitsFeed.read(config, options) : engineLimitsFeed.refresh(config, options), context, engine));
  return true;
}
