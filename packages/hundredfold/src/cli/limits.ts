import fs from "node:fs";
import { loadConfig } from "../shared/config.js";
import { declaredClaudeAccounts, declaredRemoteClaudeAccounts } from "../shared/claude-accounts-config.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { collectEngineLimits } from "../shared/engine-limits.js";
import { refreshGrokModels, refreshPiModels, refreshHermesModels, refreshOpencodeModels, refreshMusecodeModels } from "../shared/models.js";
import type { HundredfoldConfig, EngineLimitBucket, EngineLimitEngineSnapshot, EngineLimitWindow, ProviderUsage } from "../shared/types.js";
import type { EngineLimitAccountSnapshot } from "../shared/engine-limits-accounts.js";
import type { OpencodeAccountLimitSnapshot } from "../shared/engine-limits-opencode-accounts.js";
import { opencodeDiscoveryEnv } from "../engines/opencode-launch.js";
import { clearEngineHealthByOperator } from "../shared/engine-health.js";
import { datedResetsView, KIND_LABELS } from "../shared/claude-dated-reset-rules.js";
import { readDatedResets } from "../shared/claude-dated-reset-store.js";
import { resetAccountView, weeklyResetAccounts } from "../shared/claude-weekly-reset-accounts.js";
import { readWeeklyResetLedger, readWeeklyResetOptIns } from "../shared/claude-weekly-reset-store.js";
import type { WeeklyResetView } from "../shared/claude-weekly-reset-rules.js";
import type { EngineHealth } from "../shared/engine-health.js";

export interface LimitsOptions {
  json?: boolean;
  engine?: string;
  /** Clear this health key's record instead of showing limits. */
  clear?: string;
}

function formatReset(window: EngineLimitWindow): string {
  if (!window.resetsAtIso) return "";
  return `, resets ${new Date(window.resetsAtIso).toLocaleString()}`;
}

function formatDuration(minutes?: number): string {
  if (!minutes) return "";
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function formatWindow(window: EngineLimitWindow): string {
  const used = window.usedPercent === undefined ? "unknown" : `${window.usedPercent}%`;
  // A window already named by its length ("5h") needs no second statement of it ("5h/5h").
  const length = formatDuration(window.windowDurationMins);
  const duration = length && length !== window.name ? `/${length}` : "";
  return `${window.name}${duration}: ${used} used${formatReset(window)}`;
}

/**
 * The ledger buckets worth printing beside a provider reading: with a reading, the covered provider's own are
 * dropped (they would sit beside it as a second, contradictory figure); without one they stay, as an estimate.
 */
function bucketsBesideUsage(buckets: readonly EngineLimitBucket[] | undefined, usage: ProviderUsage | undefined): EngineLimitBucket[] {
  const all = buckets ?? [];
  const covered = usage?.status === "ok" ? usage.provider : undefined;
  return covered === undefined ? [...all] : all.filter((bucket) => !bucket.id.startsWith(`${covered}/`));
}

function printBuckets(buckets: readonly EngineLimitBucket[], usage?: ProviderUsage): void {
  console.log(usage?.status === "unavailable" ? "  Buckets (local estimate from this gateway's own turns):" : "  Buckets:");
  for (const bucket of buckets) {
    const label = bucket.name && bucket.name !== bucket.id ? `${bucket.id} (${bucket.name})` : bucket.id;
    const parts = (bucket.windows ?? [bucket.primary, bucket.secondary]).filter(Boolean).map((w) => formatWindow(w!));
    console.log(`    - ${label}${bucket.planType ? `, plan ${bucket.planType}` : ""}`);
    for (const part of parts) console.log(`      ${part}`);
  }
}

/** What the provider itself reports of the plan's usage, or why it cannot. */
function printProviderUsage(usage: ProviderUsage): void {
  if (usage.status !== "ok") {
    console.log(`  Provider usage: unavailable (${usage.unavailable?.message ?? "no reading"})`);
    return;
  }
  console.log(`  Provider usage (${usage.source}):`);
  for (const window of usage.windows ?? []) console.log(`    - ${formatWindow(window)}${window.limited ? " (rate limited)" : ""}`);
  if (usage.monthlyLimitUsd !== undefined && usage.consumedUsd !== undefined && usage.remainingUsd !== undefined) {
    console.log(`    - month: $${usage.consumedUsd} of $${usage.monthlyLimitUsd} used, $${usage.remainingUsd} left`);
  }
  if (usage.credit) printCredit(usage.credit);
}

/** A credit-metered provider's dollars: what the key spent, its own limit if it has one, and the account's credits. */
function printCredit(credit: NonNullable<ProviderUsage["credit"]>): void {
  const keyLimit = credit.keyLimitUsd === undefined ? "" : ` of its $${credit.keyLimitUsd} limit${credit.keyRemainingUsd === undefined ? "" : `, $${credit.keyRemainingUsd} left`}`;
  console.log(`    - key: $${credit.keyUsedUsd} spent${keyLimit}`);
  if (credit.totalUsd !== undefined && credit.usedUsd !== undefined && credit.remainingUsd !== undefined) {
    console.log(`    - credits: $${credit.usedUsd} of $${credit.totalUsd} used, $${credit.remainingUsd} left`);
  }
}

/**
 * Claude Code measures its `used_percentage` against the auto-compact window, which need not be the model's context
 * window, so a share of the latter is worked out from the token count. Without one, no window is named.
 */
function formatContext({ usedPercent, totalInputTokens, contextWindowSize }: NonNullable<EngineLimitEngineSnapshot["context"]>): string {
  if (totalInputTokens && contextWindowSize) {
    return `${Math.round((totalInputTokens / contextWindowSize) * 100)}% of ${contextWindowSize.toLocaleString()} tokens`;
  }
  return usedPercent === undefined ? "unknown" : `${usedPercent}%`;
}

function printEngine(engine: EngineLimitEngineSnapshot): void {
  const badge = engine.available ? engine.status : "missing";
  console.log(`${engine.name} (${badge})`);
  console.log(`  Source: ${engine.source}`);
  if (engine.accountPlan) console.log(`  Plan: ${engine.accountPlan}`);
  if (engine.defaultModel) console.log(`  Default model: ${engine.defaultModel}`);

  // opencode's own windows are the ledger's estimate of the default provider: the provider's reading, when it has one, replaces them.
  const shownWindows = engine.providerUsage?.status === "ok" ? [] : (engine.windows ?? []);
  if (shownWindows.length) {
    console.log(engine.providerUsage ? "  Limits (local estimate from this gateway's own turns):" : "  Limits:");
    for (const window of shownWindows) console.log(`    - ${formatWindow(window)}`);
  }
  if (engine.providerUsage) printProviderUsage(engine.providerUsage);

  // A lone bucket is worth printing when the top-level windows are not its own.
  const buckets = bucketsBesideUsage(engine.buckets, engine.providerUsage);
  if (buckets.length && (buckets.length > 1 || !shownWindows.length)) printBuckets(buckets, engine.providerUsage);

  if (engine.credits) {
    const creditBits = [
      engine.credits.unlimited === true ? "unlimited" : undefined,
      engine.credits.hasCredits === false ? "no credits" : undefined,
      engine.credits.balance ? `balance ${engine.credits.balance}` : undefined,
      engine.credits.remainingPercent !== undefined ? `${engine.credits.remainingPercent}% remaining` : undefined,
    ].filter(Boolean);
    if (creditBits.length) console.log(`  Credits: ${creditBits.join(", ")}`);
  }

  if (engine.context) {
    console.log(`  Context: ${formatContext(engine.context)}`);
  }

  if (engine.models.length) {
    console.log(`  Models: ${engine.models.map((m) => m.label || m.id).join(", ")}`);
  }

  if (engine.unsupportedReason) console.log(`  Note: ${engine.unsupportedReason}`);
  if (engine.error) console.log(`  Error: ${engine.error}`);
  if (engine.stale) console.log("  Note: latest snapshot is older than 30 minutes.");
}

function isOpencodeAccount(account: EngineLimitAccountSnapshot): account is OpencodeAccountLimitSnapshot {
  return typeof (account as Partial<OpencodeAccountLimitSnapshot>).provider === "string";
}

function formatTime(iso: string): string {
  return Number.isNaN(Date.parse(iso)) ? iso : new Date(iso).toLocaleString();
}

/** One account's card: the name and where it runs, who uses it, what it has spent and whether it is held out. */
function printAccount(engineName: string, account: EngineLimitAccountSnapshot): void {
  const where = account.location.kind === "remote" ? `remote ${account.location.host}` : "local";
  console.log(`${engineName} account ${account.label === account.account ? account.label : `${account.account} (${account.label})`} (${where})`);
  if (isOpencodeAccount(account)) {
    console.log(`  Provider: ${account.provider}${account.base ? ` (clones ${account.base})` : ""}`);
    if (account.keyEnv) console.log(`  Key: ${account.keyEnv} (${account.keySet ? "set" : "NOT SET"})`);
  }
  if (account.employees.length) console.log(`  Agents: ${account.employees.join(", ")}`);
  if (account.accountPlan) console.log(`  Plan: ${account.accountPlan}`);
  if (account.windows?.length) {
    console.log("  Limits:");
    for (const window of account.windows) console.log(`    - ${formatWindow(window)}`);
  }
  if (isOpencodeAccount(account) && account.providerUsage) printProviderUsage(account.providerUsage);
  const accountUsage = isOpencodeAccount(account) ? account.providerUsage : undefined;
  const buckets = bucketsBesideUsage(account.buckets, accountUsage);
  if (buckets.length) printBuckets(buckets, accountUsage);
  if (account.exhausted) console.log(`  Exhausted${account.exhausted.until ? ` until ${formatTime(account.exhausted.until)}` : ""}`);
  if (isOpencodeAccount(account) && account.lastFailure) {
    const { class: failureClass, at, reason } = account.lastFailure;
    console.log(`  Last failure: ${failureClass}, ${formatTime(at)}${reason ? ` (${reason})` : ""}`);
  }
  if (isOpencodeAccount(account) && account.nextTryAt) console.log(`  Next try: ${formatTime(account.nextTryAt)}`);
  if (account.hostUnreachable) console.log("  Note: the host did not answer; the windows are its last reading.");
  else if (account.noReading) console.log("  Note: no live reading for this account.");
  if (isOpencodeAccount(account)) for (const problem of account.problems ?? []) console.log(`  Problem: ${problem}`);
  if (account.error) console.log(`  Error: ${account.error}`);
}

function describeReplaced(replaced: EngineHealth): string {
  const parts = [replaced.state, replaced.failureClass, replaced.until ? `until ${replaced.until}` : undefined, replaced.window ? `window ${replaced.window}` : undefined, replaced.host ? `host ${replaced.host}` : undefined];
  return parts.filter(Boolean).join(", ");
}

/** The health key of the declared account `claude:<name>` names, local or remote: records are kept by key, a hash of its directory. */
function declaredAccountKeyOf(key: string): string | undefined {
  if (!key.startsWith("claude:")) return undefined;
  const name = key.slice("claude:".length);
  try {
    const config = loadConfig();
    return [...declaredClaudeAccounts(config), ...declaredRemoteClaudeAccounts(config)].find((account) => account.name === name)?.key;
  } catch {
    return undefined; // A config that will not load leaves the key as written, which needs no config.
  }
}

/** Write a clear for one health key, or for the account a name stands for: for a reset the limits readout cannot see. */
function clearHealth(given: string): void {
  let key = given;
  let replaced = clearEngineHealthByOperator(key);
  const declared = replaced ? undefined : declaredAccountKeyOf(given);
  if (declared) {
    key = declared;
    replaced = clearEngineHealthByOperator(key);
  }
  const named = key === given ? given : `${given} (${key})`;
  if (!replaced) {
    console.log(`Nothing to clear: ${named} has no record (a key is an engine, or a Claude account such as claude:<profile>).`);
    return;
  }
  console.log(`Cleared ${named} (was ${describeReplaced(replaced)}).`);
  console.log("Sessions standing in for it go back to it at their next turn; one waiting on its stand-in's limit hands back within a minute.");
}

const RESET_STATES: Record<WeeklyResetView["state"], string> = {
  unknown: "on",
  used: "used",
  "not-offered": "not offered for this account",
  unrecognised: "Claude Code's wording was not recognised",
  "needs-person": "stopped at a question from Claude Code",
  uncertain: "could not confirm the last attempt",
};

/** One line per account the weekly 5-hour limit reset is switched on for. */
export function weeklyResetLines(config: HundredfoldConfig): string[] {
  const optedIn = readWeeklyResetOptIns();
  const ledger = readWeeklyResetLedger();
  return weeklyResetAccounts(config).filter((account) => optedIn.has(account.key)).map((account) => {
    const view = resetAccountView({ account, enabled: true, ledger, now: Date.now() });
    const used = view.lastUsedAt ? `, last used ${formatTime(view.lastUsedAt)}` : "";
    const next = view.nextAvailableAt ? `, next available ${formatTime(view.nextAvailableAt)}` : "";
    return `Weekly 5-hour limit reset, ${account.label}: ${RESET_STATES[view.state]}${used}${next}`;
  });
}

/** One line per one-off reset still held. */
export function datedResetLines(config: HundredfoldConfig): string[] {
  const record = readDatedResets();
  if (!record) return ["One-off limit resets: the record cannot be read (see docs/usage-limits.md)"];
  return weeklyResetAccounts(config).flatMap((account) => datedResetsView(record, account.key, Date.now()).resets
    .filter((reset) => reset.state === "held" || reset.state === "needs-person")
    .map((reset) => `One-off ${KIND_LABELS[reset.kind]} limit reset, ${account.label}: use by ${formatTime(reset.useBy)}${reset.state === "held" ? "" : ", to be used by you"}`));
}

export async function runLimits(opts: LimitsOptions = {}): Promise<void> {
  if (!fs.existsSync(HUNDREDFOLD_HOME)) {
    (opts.json ? console.error : console.log)("Gateway is not set up. Run \"hundredfold setup\" first.");
    return;
  }
  if (opts.clear !== undefined) {
    clearHealth(opts.clear);
    return;
  }

  const config = loadConfig();
  await refreshPiModels(config);
  await refreshOpencodeModels(config, { env: opencodeDiscoveryEnv(config) });
  await refreshGrokModels(config);
  await refreshMusecodeModels(config);
  await refreshHermesModels(config);
  const snapshot = await collectEngineLimits(config, { engine: opts.engine });

  if (opts.json) {
    console.log(JSON.stringify(snapshot, null, 2));
    return;
  }

  console.log(`Engine limits (${new Date(snapshot.generatedAt).toLocaleString()})`);
  for (const engine of Object.values(snapshot.engines)) {
    console.log("");
    printEngine(engine);
  }
  // A card per account, beside the engines: Claude's and opencode's declared ones.
  for (const [engineName, accounts] of Object.entries(snapshot.accounts ?? {})) {
    for (const account of accounts) {
      console.log("");
      printAccount(engineName, account);
    }
  }
  const resets = [...weeklyResetLines(config), ...datedResetLines(config)];
  if (resets.length > 0) console.log(`\n${resets.join("\n")}`);
}
