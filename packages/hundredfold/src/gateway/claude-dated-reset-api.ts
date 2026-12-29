import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { datedResetsView, newReset } from "../shared/claude-dated-reset-rules.js";
import { changeDatedResets, DATED_RESET_KINDS, readDatedResets, type DatedResetKind, type DatedResetRecord } from "../shared/claude-dated-reset-store.js";
import { claudeIdentity, weeklyResetAccounts, type ResetAccount } from "../shared/claude-weekly-reset-accounts.js";
import type { EngineLimitAccountSnapshot } from "../shared/engine-limits-accounts.js";
import type { EngineLimitsResponse, HundredfoldConfig } from "../shared/types.js";
import type { ApiContext } from "./api.js";
import { claudeDatedResets } from "./claude-dated-reset.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, type ParsedRoute } from "./route-helpers.js";

/**
 * One-off limit resets with a use-by date (docs/usage-limits.md). Every write is operator only and answers
 * `{ account, datedResets }`.
 *
 *   POST   /api/engine-limits/dated-resets            `{ account, kind, useBy }`: record one held
 *   PATCH  /api/engine-limits/dated-resets/:id        `{ state: "used" | "held" }`
 *   DELETE /api/engine-limits/dated-resets/:id
 *   PUT    /api/engine-limits/dated-resets/auto-use   `{ account, enabled }`: use them automatically on this account
 *
 * Each local Claude account carries its `datedResets` on `GET /api/engine-limits`, beside `weeklyReset`.
 */

const BASE = "/api/engine-limits/dated-resets";
/** A use-by date further off than this is a mistyped one. */
const FURTHEST_USE_BY_MS = 400 * 86_400_000;

/** The CLI's record of who is signed in can be large, and says nothing while there are no attempts to match. */
const viewOf = (record: DatedResetRecord | undefined, account: ResetAccount, now: number) =>
  datedResetsView(record, account.key, now, record?.attempts.length ? claudeIdentity(account.profile) : undefined);

/** Puts each local account's `datedResets` on the limits response. */
export function withDatedResets(response: EngineLimitsResponse, config: HundredfoldConfig): EngineLimitsResponse {
  const claude = response.engines.claude;
  if (!claude) return response;
  const record = readDatedResets();
  const now = Date.now();
  const views = new Map(weeklyResetAccounts(config).map((account) => [account.key, viewOf(record, account, now)]));
  const viewed = <T extends object>(snapshot: T, key: string): T => {
    const datedResets = views.get(key);
    return datedResets ? { ...snapshot, datedResets } : snapshot;
  };
  const accounts = response.accounts?.claude?.map((card: EngineLimitAccountSnapshot) => {
    const { datedResets: _copiedFromTheEngineCard, ...own } = card;
    return viewed(own, card.account);
  });
  return {
    ...response,
    engines: { ...response.engines, claude: viewed(claude, "claude") },
    ...(accounts ? { accounts: { ...response.accounts, claude: accounts } } : {}),
  };
}

/** A write that was refused: what to answer. */
interface Refusal {
  status: number;
  error: string;
}

type Body = Record<string, unknown>;
type Written = Refusal | { account: string };

const refused = (error: string, status = 400): Refusal => ({ status, error });
const NOT_AN_ACCOUNT = refused("account must be the default login (claude) or a Claude account declared on this machine");
const UNWRITABLE = refused("the record of one-off resets cannot be read or written; see docs/usage-limits.md", 409);
const UNKNOWN_RESET = refused("no such reset", 404);

const localAccount = (key: unknown, config: HundredfoldConfig): string | undefined =>
  weeklyResetAccounts(config).find((account) => account.key === key)?.key;

/** Runs `change` on the record; its refusal, or the write's failure, is the answer. */
function write(change: (record: DatedResetRecord) => Written): Written {
  let written: Written = UNWRITABLE;
  const saved = changeDatedResets((record) => {
    written = change(record);
    return "account" in written;
  });
  return saved || "error" in (written as Written) ? written : UNWRITABLE;
}

function useByProblem(useBy: unknown, now: number): string | undefined {
  const at = typeof useBy === "string" ? Date.parse(useBy) : Number.NaN;
  if (!Number.isFinite(at)) return "useBy must be an ISO date and time";
  if (at <= now) return "useBy is in the past";
  return at - now > FURTHEST_USE_BY_MS ? "useBy is more than 400 days away" : undefined;
}

function add(body: Body, config: HundredfoldConfig): Written {
  const account = localAccount(body.account, config);
  if (!account) return NOT_AN_ACCOUNT;
  if (!DATED_RESET_KINDS.includes(body.kind as DatedResetKind)) return refused(`kind must be one of ${DATED_RESET_KINDS.join(", ")}`);
  const problem = useByProblem(body.useBy, Date.now());
  if (problem) return refused(problem);
  const useBy = new Date(body.useBy as string).toISOString();
  return write((record) => {
    record.resets.push(newReset({ account, kind: body.kind as DatedResetKind, useBy, source: "entered" }, Date.now()));
    return { account };
  });
}

function setState(id: string, body: Body): Written {
  const { state } = body;
  if (state !== "used" && state !== "held") return refused('state must be "used" or "held"');
  return write((record) => {
    const reset = record.resets.find((each) => each.id === id);
    if (!reset) return UNKNOWN_RESET;
    if (state === "held" && Date.parse(reset.useBy) <= Date.now()) return refused("its use-by date has passed");
    reset.state = state;
    return { account: reset.account };
  });
}

function remove(id: string): Written {
  return write((record) => {
    const reset = record.resets.find((each) => each.id === id);
    if (!reset) return UNKNOWN_RESET;
    record.resets = record.resets.filter((each) => each.id !== id);
    return { account: reset.account };
  });
}

function setAutoUse(body: Body, config: HundredfoldConfig): Written {
  const account = localAccount(body.account, config);
  if (!account) return NOT_AN_ACCOUNT;
  if (typeof body.enabled !== "boolean") return refused("enabled must be true or false");
  return write((record) => {
    record.accounts[account] = { ...record.accounts[account], autoUse: body.enabled as boolean };
    return { account };
  });
}

type Write = (body: Body) => Written;

/** The write this request names, or undefined when it is not one of these routes. */
function writeFor({ method, pathname }: ParsedRoute, config: HundredfoldConfig): Write | undefined {
  if (method === "POST" && pathname === BASE) return (body) => add(body, config);
  if (method === "PUT" && pathname === `${BASE}/auto-use`) return (body) => setAutoUse(body, config);
  const id = matchRoute(`${BASE}/:id`, pathname)?.id;
  if (!id) return undefined;
  if (method === "PATCH") return (body) => setState(id, body);
  return method === "DELETE" ? () => remove(id) : undefined;
}

export async function handleClaudeDatedResetApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, context: ApiContext): Promise<boolean> {
  const config = context.getConfig();
  const run = writeFor(route, config);
  if (!run) return false;
  let body: Body = {};
  if (route.method !== "DELETE") {
    const read = await readJsonBody(req, res);
    if (!read.ok) return true;
    body = typeof read.body === "object" && read.body !== null && !Array.isArray(read.body) ? read.body as Body : {};
  }
  const written = run(body);
  if ("error" in written) {
    if (written.status === 400) return (badRequest(res, written.error), true);
    return (json(res, { error: written.error }, written.status), true);
  }
  // What was just entered may be due to be told of already.
  claudeDatedResets.remind(config);
  // A reset can outlive its account's declaration, and then there is no login to ask after.
  const account = weeklyResetAccounts(config).find((each) => each.key === written.account);
  const record = readDatedResets();
  const datedResets = account ? viewOf(record, account, Date.now()) : datedResetsView(record, written.account, Date.now());
  json(res, { account: written.account, datedResets });
  return true;
}
