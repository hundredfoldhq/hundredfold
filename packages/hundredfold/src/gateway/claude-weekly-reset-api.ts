import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { readWeeklyResetLedger, readWeeklyResetOptIns, setWeeklyResetOptIn } from "../shared/claude-weekly-reset-store.js";
import { weeklyResetAccounts, type ResetAccount } from "../shared/claude-weekly-reset-accounts.js";
import type { EngineLimitAccountSnapshot } from "../shared/engine-limits-accounts.js";
import type { EngineLimitsResponse, HundredfoldConfig } from "../shared/types.js";
import type { ApiContext } from "./api.js";
import { claudeWeeklyReset } from "./claude-weekly-reset.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, type ParsedRoute } from "./route-helpers.js";

/**
 * The weekly 5-hour limit reset (docs/usage-limits.md).
 *
 *   PUT /api/engine-limits/weekly-reset   `{ account, enabled }`: switch it on or off for the default login or a Claude
 *                                         account declared on this machine. Operator only.
 *
 * Each such account carries its `weeklyReset` on `GET /api/engine-limits`: on `engines.claude` for the default login,
 * and on its entry under `accounts.claude`. Remote accounts carry none.
 */

/** Puts each local account's `weeklyReset` on the limits response. */
export function withWeeklyReset(response: EngineLimitsResponse, config: HundredfoldConfig): EngineLimitsResponse {
  const claude = response.engines.claude;
  if (!claude) return response;
  const optedIn = readWeeklyResetOptIns();
  const ledger = readWeeklyResetLedger();
  const views = new Map(weeklyResetAccounts(config).map((account) => [account.key, claudeWeeklyReset.view(account, optedIn.has(account.key), ledger)]));
  const viewed = <T extends object>(snapshot: T, key: string): T => {
    const weeklyReset = views.get(key);
    return weeklyReset ? { ...snapshot, weeklyReset } : snapshot;
  };
  const accounts = response.accounts?.claude?.map((card: EngineLimitAccountSnapshot) => {
    const { weeklyReset: _copiedFromTheEngineCard, ...own } = card;
    return viewed(own, card.account);
  });
  return {
    ...response,
    engines: { ...response.engines, claude: viewed(claude, "claude") },
    ...(accounts ? { accounts: { ...response.accounts, claude: accounts } } : {}),
  };
}

type Parsed = { ok: true; account: ResetAccount; enabled: boolean } | { ok: false; error: string };

function parsedSwitch(body: unknown, config: HundredfoldConfig): Parsed {
  const record = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
  if (typeof record.enabled !== "boolean") return { ok: false, error: "enabled must be true or false" };
  const account = weeklyResetAccounts(config).find((entry) => entry.key === record.account);
  if (!account) return { ok: false, error: "account must be the default login (claude) or a Claude account declared on this machine" };
  return { ok: true, account, enabled: record.enabled };
}

export async function handleClaudeWeeklyResetApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  if (route.method !== "PUT" || route.pathname !== "/api/engine-limits/weekly-reset") return false;
  const body = await readJsonBody(req, res);
  if (!body.ok) return true;
  const parsed = parsedSwitch(body.body, context.getConfig());
  if (!parsed.ok) return (badRequest(res, parsed.error), true);
  setWeeklyResetOptIn(parsed.account.key, parsed.enabled);
  json(res, { account: parsed.account.key, weeklyReset: claudeWeeklyReset.view(parsed.account, parsed.enabled) });
  return true;
}
