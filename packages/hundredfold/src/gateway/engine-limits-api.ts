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
import { handleAccountBoostApi } from "./account-boost-api.js";
import { handleClaudeDatedResetApi, withDatedResets } from "./claude-dated-reset-api.js";
import { handleClaudeWeeklyResetApi, withWeeklyReset } from "./claude-weekly-reset-api.js";

/**
 * The Engines page (docs/engine-logins.md).
 *
 *   GET  /api/engine-limits               usage windows and logins, from what the limits feed holds; never waits for a
 *                                         CLI or an SSH host. `?engine=` asks for one engine, configured or not.
 *   POST /api/engine-limits/refresh       read everything again, cached readings included, and answer at once with
 *                                         what is held (operator only)
 *   POST /api/engine-limits/logins/retry  `{ key }`: read that login again and restart the sessions its sign-out
 *                                         stopped (operator only). Answers at once; the GET carries the run as it goes.
 *   GET|PUT|DELETE /api/engine-limits/boost  the temporary account boost (account-boost-api.ts)
 *   PUT  /api/engine-limits/weekly-reset  the weekly 5-hour limit reset's switch (claude-weekly-reset-api.ts)
 *   POST|PATCH|PUT|DELETE /api/engine-limits/dated-resets…  one-off resets with a use-by date (claude-dated-reset-api.ts)
 *
 * A session the reader may not open (a private board's) is never named in any of the three. The retry restarts it with the
 * rest, which tells them nothing of it, and the row says only that there are some.
 */

/** A login with what it stopped, and the retry asked of it. */
export interface LoginRow extends EngineLogin {
  stopped?: StoppedSession[];
  /** Its sign-out also stopped sessions this reader may not open. */
  stoppedHidden?: true;
  retry?: LoginRetryView;
}

/** A retry as one reader is told of it. */
export interface LoginRetryView extends LoginRetry {
  /** It also went to sessions this reader may not open. */
  hidden?: true;
}

/** Whether the reader may open a session, and so be told its name. */
export type ReadsSession = (session: StoppedSession) => boolean;

/** The run, naming only the sessions the reader may open. */
function retryFor(retry: LoginRetry, reads: ReadsSession): LoginRetryView {
  const { proof, ...run } = retry;
  const restarted = run.restarted.filter(reads);
  const skipped = run.skipped.filter(reads);
  const named = proof && reads(proof) ? proof : undefined;
  const hidden = named !== proof || restarted.length < run.restarted.length || skipped.length < run.skipped.length;
  return { ...run, restarted, skipped, ...(named ? { proof: named } : {}), ...(hidden ? { hidden: true as const } : {}) };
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

/** The stopped sessions the reader may open, and whether there are others. What they say of the login is said either way. */
function stoppedFor(login: EngineLogin, stopped: StoppedSession[], reads: ReadsSession): Partial<LoginRow> {
  const named = stopped.filter(reads);
  return {
    ...(named.length > 0 ? { stopped: named } : {}),
    ...(named.length < stopped.length ? { stoppedHidden: true as const } : {}),
    ...knownBySessions(login, stopped),
  };
}

function decorated(login: EngineLogin, stopped: StoppedSession[] | undefined, reads: ReadsSession): LoginRow {
  const retry = loginRetries.report(login.key);
  return { ...login, ...(stopped ? stoppedFor(login, stopped, reads) : {}), ...(retry ? { retry: retryFor(retry, reads) } : {}) };
}

/** The response with each login's stopped sessions and retry, and a row for any login that has either and is not listed. */
function withStoppedSessions(response: EngineLimitsResponse, context: ApiContext, engine: string | undefined, reads: ReadsSession): EngineLimitsResponse {
  const stopped = stoppedSessionsByLogin(context);
  const rows = (response.logins ?? []).map((login) => decorated(login, stopped.get(login.key), reads));
  const listed = new Set(rows.map((row) => row.key));
  const unlisted = [...new Set([...stopped.keys(), ...loginRetries.reported()])].flatMap((key) => {
    const ref = listed.has(key) ? undefined : refOf(key);
    // A host still being read may yet list it.
    if (!ref || (engine && ref.engine !== engine) || (key.includes("@") && response.loginsPending)) return [];
    return [decorated(unlistedRow(ref, stopped.get(key)), stopped.get(key), reads)];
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

async function handleRetry(req: HttpRequest, res: ServerResponse, context: ApiContext, reads: () => ReadsSession): Promise<void> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;
  const key = (parsed.body as { key?: unknown } | null)?.key;
  if (typeof key !== "string" || !key) return badRequest(res, "key must name a login");
  const login = namedLogin(key, context);
  if (!login) return json(res, { error: `no login "${key}"` }, 404);
  json(res, { key, retry: retryFor(loginRetries.start(login, context), reads()) }, 202);
}

/** The account boost and the limit resets: the operator's per-account controls under this path. */
async function handleAccountControls(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  return (await handleAccountBoostApi(req, res, route, context)) || (await handleClaudeWeeklyResetApi(req, res, route, context))
    || handleClaudeDatedResetApi(req, res, route, context);
}

export async function handleEngineLimitsApi(
  req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext, reads: () => ReadsSession,
): Promise<boolean> {
  const { method, pathname, url } = route;
  if (await handleAccountControls(req, res, route, context)) return true;
  if (method === "POST" && pathname === "/api/engine-limits/logins/retry") return (await handleRetry(req, res, context, reads), true);
  const read = method === "GET" && pathname === "/api/engine-limits";
  if (!read && !(method === "POST" && pathname === "/api/engine-limits/refresh")) return false;
  const engine = url.searchParams.get("engine") || undefined;
  const config = context.getConfig();
  const options = { engine, employees: orgRegistry(config).values() };
  const limits = withDatedResets(withWeeklyReset(read ? engineLimitsFeed.read(config, options) : engineLimitsFeed.refresh(config, options), config), config);
  json(res, withStoppedSessions(limits, context, engine, reads()));
  return true;
}
