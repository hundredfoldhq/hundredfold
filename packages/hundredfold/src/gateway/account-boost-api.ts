import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { clearAccountBoost, writeAccountBoost, type AccountBoost } from "../shared/account-boost-store.js";
import { isBoostableAccount, boostAccountLabel } from "../sessions/account-boost.js";
import { accountBoostView, boostAccountView } from "../sessions/account-boost-view.js";
import { readEngineHealth } from "../shared/engine-health.js";
import type { ApiContext } from "./api.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, type ParsedRoute } from "./route-helpers.js";

/**
 * The temporary account boost (docs/internals/fallback-chains.md, "Account boost"); the Engines page's control.
 *
 *   GET    /api/engine-limits/boost   the boost that is on, and each account that can be boosted with its headroom and reset time
 *   PUT    /api/engine-limits/boost   `{ account, endsAt? }`: boost that account until `endsAt` (ISO), by default the reset of its
 *                                     tightest usage window. Replaces a boost that is on. Operator only.
 *   DELETE /api/engine-limits/boost   turn it off. Operator only.
 *
 * Runtime state only: the boost lives under the instance's `state/` directory and never writes `config.yaml` or an agent's file.
 */

type Parsed = { ok: true; boost: AccountBoost } | { ok: false; error: string; status: 400 | 409 };

function endOf(body: Record<string, unknown>, standing: ReturnType<typeof boostAccountView>, now: Date): { endsAt: string; endsAtSource: AccountBoost["endsAtSource"]; window?: string } | string {
  if (body.endsAt === undefined || body.endsAt === null) {
    if (!standing.resetsAt || Date.parse(standing.resetsAt) <= now.getTime()) return `no reset time is known for ${standing.label}; give endsAt`;
    return { endsAt: standing.resetsAt, endsAtSource: "reset", ...(standing.window ? { window: standing.window } : {}) };
  }
  const at = typeof body.endsAt === "string" ? Date.parse(body.endsAt) : Number.NaN;
  if (!Number.isFinite(at)) return "endsAt must be an ISO date-time";
  if (at <= now.getTime()) return "endsAt must be in the future";
  return { endsAt: new Date(at).toISOString(), endsAtSource: "custom" };
}

function parsedBoost(body: unknown, context: ApiContext, now: Date): Parsed {
  const record = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const account = typeof record.account === "string" ? record.account.trim() : "";
  const config = context.getConfig();
  if (!account || !isBoostableAccount(config, account)) {
    return { ok: false, status: 400, error: "account must be the default login (claude) or a Claude account declared on this machine" };
  }
  const standing = boostAccountView(config, account, now, readEngineHealth());
  if (standing.state === "exhausted") return { ok: false, status: 409, error: `${boostAccountLabel(config, account)} is at its limit; a boost on it would route nothing` };
  const end = endOf(record, standing, now);
  if (typeof end === "string") return { ok: false, status: 400, error: end };
  return { ok: true, boost: { account, startedAt: now.toISOString(), ...end } };
}

export async function handleAccountBoostApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  if (route.pathname !== "/api/engine-limits/boost") return false;
  const now = new Date();
  if (route.method === "GET") return (json(res, accountBoostView(context.getConfig(), now)), true);
  if (route.method === "DELETE") {
    clearAccountBoost();
    return (json(res, accountBoostView(context.getConfig(), now)), true);
  }
  if (route.method !== "PUT") return false;
  const body = await readJsonBody(req, res);
  if (!body.ok) return true;
  const parsed = parsedBoost(body.body, context, now);
  if (!parsed.ok) return (parsed.status === 400 ? badRequest(res, parsed.error) : json(res, { error: parsed.error }, parsed.status), true);
  writeAccountBoost(parsed.boost);
  json(res, accountBoostView(context.getConfig(), now));
  return true;
}
