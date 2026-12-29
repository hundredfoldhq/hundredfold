import fs from "node:fs";
import { pressLimitReset, type PressResult } from "../engines/claude-limit-reset-press.js";
import { statedNextAvailable, type ResetOffer } from "../engines/claude-limit-reset-screen.js";
import { KIND_LABELS, useByText } from "../shared/claude-dated-reset-rules.js";
import { notifyOperatorChannel } from "../sessions/operator-notification.js";
import { oneResetRun } from "./claude-limit-reset-lock.js";
import { engineLimitsFeed } from "./engine-limits-feed.js";
import { buildEngineChildEnv } from "../shared/child-env.js";
import { CLAUDE_ALTERNATE_AUTH_ENV, claudeControlRequest } from "../shared/claude-cli-control.js";
import { CLAUDE_USAGE_TTL_MS } from "../shared/claude-cli-usage.js";
import { claudeJsonPathFor, claudeProfileDirExists, type ClaudeProfile } from "../shared/claude-profile.js";
import { seedTrust } from "../shared/claude-settings.js";
import { recordUsageSample, sampleFromSnapshot, usageHistoryPath } from "../shared/claude-usage-history.js";
import {
  accountDigest, claudeIdentity, cliRecord, resetAccountView, weeklyResetAccounts, type ResetAccount,
} from "../shared/claude-weekly-reset-accounts.js";
import {
  attemptsFor, ledgerRefusal, NEXT_AVAILABLE_DEFAULT_MS, provesReset, readingDecision, usageForReset,
  type ResetDecision, type UsageForReset, type WeeklyResetView,
} from "../shared/claude-weekly-reset-rules.js";
import {
  readWeeklyResetLedger, readWeeklyResetOptIns, writeWeeklyResetLedger, type LimitResetAttempt, type LimitResetLedger, type LimitResetOutcome,
} from "../shared/claude-weekly-reset-store.js";
import { clearResetFiveHourHealth } from "../shared/engine-health-clear.js";
import { collectClaudeLimits } from "../shared/engine-limits-claude.js";
import { windowsFromClaudeUsage } from "../shared/engine-limits-claude-usage.js";
import { isRecord, type JsonRecord } from "../shared/engine-limits-util.js";
import { logger } from "../shared/logger.js";
import { CLAUDE_WEEKLY_RESET_DIR } from "../shared/paths.js";
import { resolveBin } from "../shared/resolve-bin.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { clearClaudeRateLimit, readClaudeUsageState } from "../shared/usageAwareness.js";

/**
 * Using Claude Code's weekly 5-hour limit reset for the operator (docs/usage-limits.md). Off until switched on per
 * account, and only for accounts signed in on this machine.
 *
 * It runs after the limits refresh and when a turn finds an account at its limit; it has no timer of its own. One run
 * at a time, across every account. The gateway never calls Anthropic and never reads the login's token: the CLI reads
 * the usage and the CLI presses the key.
 */

/** The environment both the reading and the press run in, so the two are of one login: the stored one. */
function cliEnv(profile: ClaudeProfile): Record<string, string> {
  return buildEngineChildEnv(process.env, { claudeProfile: profile, scrubClaudeCode: true, denyExact: CLAUDE_ALTERNATE_AUTH_ENV });
}

/**
 * When the CLI last fetched this account's usage from Anthropic. It answers `get_usage` from that copy for about a
 * minute, so a reading older than the question was not a new one. Undefined when it keeps no copy for this account.
 */
export function usageFetchedAt(profile: ClaudeProfile, identity: string): number | undefined {
  const copy = cliRecord(profile, "cachedUsageUtilization");
  return copy && accountDigest(copy.accountUuid) === identity && typeof copy.fetchedAtMs === "number" ? copy.fetchedAtMs : undefined;
}

/** A little past how long the CLI answers from its copy. */
export const CLI_USAGE_COPY_MS = 65_000;

/**
 * How long after the press the first proving reading is asked for: until nothing can still say the window is spent. In
 * any profile signed in to the account, the CLI may answer from a copy fetched just before the press, and the gateway
 * then hands that answer out for as long as it keeps a reading. Asked sooner, a limit written down from such an answer
 * would be newer than the proof, and would hold the account out until the window's old reopening.
 */
export const PROOF_AFTER_MS = CLI_USAGE_COPY_MS + CLAUDE_USAGE_TTL_MS + 5_000;

const claudeBin = (config: HundredfoldConfig): string => resolveBin("claude", config.engines.claude?.bin);

/** A reading taken now by the CLI, past every cache. Undefined when it cannot be had. */
export async function readUsageNow(config: HundredfoldConfig, profile: ClaudeProfile): Promise<JsonRecord | undefined> {
  const env = cliEnv(profile);
  if (env.HUNDREDFOLD_CLAUDE_USAGE_API === "off") return undefined;
  const read = await claudeControlRequest({ bin: claudeBin(config), subtype: "get_usage", profile, env });
  return read.ok && isRecord(read.response.rate_limits) ? read.response.rate_limits : undefined;
}

/** What a terminal for `/limit-reset` runs as: the CLI, a trusted directory of its own, and the profile's stored login. */
export function resetTerminal(config: HundredfoldConfig, profile: ClaudeProfile): { bin: string; cwd: string; env: Record<string, string> } {
  fs.mkdirSync(CLAUDE_WEEKLY_RESET_DIR, { recursive: true });
  // Without trust the folder dialog stands in front of the command; a named profile's directory is never created.
  seedTrust(claudeJsonPathFor(profile), CLAUDE_WEEKLY_RESET_DIR, { createDir: !profile });
  const env = { ...cliEnv(profile), CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: "1", DISABLE_AUTOUPDATER: "1" };
  return { bin: claudeBin(config), cwd: CLAUDE_WEEKLY_RESET_DIR, env };
}

function press(config: HundredfoldConfig, profile: ClaudeProfile, commit: () => boolean): Promise<PressResult> {
  return pressLimitReset({ ...resetTerminal(config, profile), commit });
}

/**
 * After a proven reset: read the account again, record the usage a waiting session wakes on, and end the record of the
 * 5-hour limit that was there when the proving reading was asked for (`provenAtMs`). That is later than the press: a
 * reading answered from a copy of the old usage writes the spent window down again. A record of anything else, or a
 * later one, is left to the readings.
 */
export async function clearLimitRecords(config: HundredfoldConfig, account: ResetAccount, rateLimits: JsonRecord, provenAtMs: number): Promise<void> {
  const windows = windowsFromClaudeUsage(rateLimits);
  const otherSpent = usageForReset(rateLimits)?.otherSpent ?? true;
  // Every profile signed in to the same Claude account had the same window reset.
  const identity = claudeIdentity(account.profile);
  const same = weeklyResetAccounts(config).filter((other) => other.key === account.key || (identity !== undefined && claudeIdentity(other.profile) === identity));
  for (const each of same) {
    const snapshot = await collectClaudeLimits(config, each.profile, { fresh: true });
    // The history folds a reading into one taken minutes before, which here is the spent one a waiting session would
    // go on reading; so the proof is kept as a sample of its own.
    const proof = sampleFromSnapshot({ ...snapshot, status: "live", windows }, Date.now());
    if (proof) recordUsageSample(proof, usageHistoryPath(each.key), { keepApart: true });
    clearResetFiveHourHealth(each.key, provenAtMs, otherSpent);
    const limitedAt = readClaudeUsageState(each.key).lastRateLimitAt;
    if (limitedAt === undefined || Date.parse(limitedAt) < provenAtMs) clearClaudeRateLimit(each.key);
  }
  // The Engines page answers from what it holds.
  engineLimitsFeed.refresh(config, { engine: "claude" });
}

export interface WeeklyResetDeps {
  now: () => number;
  identity: typeof claudeIdentity;
  readUsage: typeof readUsageNow;
  fetchedAt: typeof usageFetchedAt;
  /** How long to wait out a copy the CLI answered from. */
  usageCopyMs: number;
  press: typeof press;
  cleared: typeof clearLimitRecords;
  notify: (message: string, onResult: (sent: boolean) => void) => void;
  optIns: () => Set<string>;
  readLedger: () => LimitResetLedger | undefined;
  writeLedger: (ledger: LimitResetLedger) => void;
  /** Waits before each reading taken to prove a reset. */
  proofDelaysMs: readonly number[];
}

const DEFAULT_DEPS: WeeklyResetDeps = {
  now: Date.now,
  identity: claudeIdentity,
  readUsage: readUsageNow,
  fetchedAt: usageFetchedAt,
  usageCopyMs: CLI_USAGE_COPY_MS,
  press,
  cleared: clearLimitRecords,
  notify: (message, onResult) => notifyOperatorChannel(message, onResult),
  optIns: () => readWeeklyResetOptIns(),
  readLedger: () => readWeeklyResetLedger(),
  writeLedger: (ledger) => writeWeeklyResetLedger(ledger),
  proofDelaysMs: [PROOF_AFTER_MS, 20_000, 30_000],
};

const NOT_OFFERED_NOTICE_MS = 7 * 86_400_000;

/** One account's run: who, as whom, and the attempt once it is on record. */
interface Run {
  config: HundredfoldConfig;
  account: ResetAccount;
  identity: string;
  /** The window the press would be made in. */
  windowResetsAt: number;
  attempt?: LimitResetAttempt;
}

type Notice = Exclude<LimitResetOutcome, "submitting"> | "needs-person-entered";

const NOTICES: Record<Notice, (label: string) => string> = {
  used: (label) => `Used this week's 5-hour limit reset on the Claude account "${label}". The usage still counts towards the weekly limit.`,
  uncertain: (label) => `Tried the weekly 5-hour limit reset on the Claude account "${label}" and could not confirm it. It may or may not have been used. It will not be tried again in this 5-hour window.`,
  "needs-person": (label) => `The weekly 5-hour limit reset on the Claude account "${label}" stopped at a question from Claude Code, which was not answered. Open Claude Code on that account to see it.`,
  "needs-person-entered": (label) => `The weekly 5-hour limit reset on the Claude account "${label}" was entered and Claude Code then asked a question, which was not answered. The reset may have been used. Open Claude Code on that account to see it.`,
  "not-offered": (label) => `The Claude account "${label}" is at its 5-hour limit, but Claude Code does not offer /limit-reset on it. Anthropic enables it per account.`,
  unrecognised: (label) => `The Claude account "${label}" is at its 5-hour limit, but Claude Code's wording for /limit-reset was not recognised, so it was not entered.`,
};

/** Claude Code asked to use a one-off reset where the weekly one was wanted. */
function oneOffNotice(label: string, offer: ResetOffer | undefined): string {
  const shown = offer ? ` (a ${KIND_LABELS[offer.kind]} reset, use by ${useByText(offer.useBy)})` : "";
  return `Claude Code offered a one-off reset${shown} on the Claude account "${label}" instead of the weekly 5-hour one. It was left unused, and the weekly reset was not used either. It will not be tried again in this 5-hour window.`;
}

/**
 * Puts on the record a weekly reset that opening `/limit-reset` for a one-off one spent, or may have, so that it is not
 * tried again and the card says so. Written whether or not the weekly reset is switched on.
 */
export function recordWeeklySpentElsewhere(entry: {
  account: string; identity: string; windowResetsAt: number; outcome: "used" | "uncertain"; answer?: string;
}): boolean {
  const now = Date.now();
  const ledger = readWeeklyResetLedger();
  if (!ledger) return false;
  const stated = entry.answer === undefined ? undefined : statedNextAvailable(entry.answer, now);
  const next = stated ?? (entry.outcome === "used" ? now + NEXT_AVAILABLE_DEFAULT_MS : undefined);
  ledger.attempts.push({
    account: entry.account, identity: entry.identity, outcome: entry.outcome,
    at: new Date(now).toISOString(), windowResetsAt: new Date(entry.windowResetsAt).toISOString(),
    ...(next === undefined ? {} : { nextAvailableAt: new Date(next).toISOString() }),
  });
  try {
    writeWeeklyResetLedger(ledger);
    return true;
  } catch (error) {
    logger.warn(`Claude weekly reset: could not write its record: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export class ClaudeWeeklyReset {
  private readonly deps: WeeklyResetDeps;
  private running: Promise<void> | undefined;
  private again = false;
  /** The account being pressed now. */
  private pressing: string | undefined;
  private recovered = false;
  /** The gateway is stopping: nothing further is pressed, as its proof would never be read. */
  private stopped = false;

  constructor(deps: Partial<WeeklyResetDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
  }

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Looks at every opted-in account. A call made while a run is out gets one more look after it, never a second run. */
  evaluate(config: HundredfoldConfig): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.sweep(config).finally(() => { this.running = undefined; });
    return this.running;
  }

  /** A turn found this account at its limit. */
  accountLimited(config: HundredfoldConfig, account: string): Promise<void> {
    return this.deps.optIns().has(account) ? this.evaluate(config) : Promise.resolve();
  }

  /**
   * An attempt still marked as going in, when nothing here is pressing, was cut off by a stop: whether it went in is
   * not known. Run before this process's first look, which is after boot, when the operator can be told.
   */
  private recover(config: HundredfoldConfig): void {
    this.recovered = true;
    const ledger = this.deps.readLedger();
    if (!ledger) return logger.warn("Claude weekly reset: its record cannot be read, so nothing will be pressed. See docs/usage-limits.md.");
    const lost = ledger.attempts.filter((attempt) => attempt.outcome === "submitting");
    if (lost.length === 0) return;
    for (const attempt of lost) attempt.outcome = "uncertain";
    this.save(ledger);
    const labels = new Map(weeklyResetAccounts(config).map((account) => [account.key, account.label]));
    for (const attempt of lost) this.tell("uncertain", labels.get(attempt.account) ?? attempt.account);
  }

  view(account: ResetAccount, enabled: boolean, ledger: LimitResetLedger | undefined = this.deps.readLedger()): WeeklyResetView {
    return resetAccountView({
      account, enabled, ledger,
      identity: this.deps.identity, pressing: this.pressing === account.key, now: this.deps.now(),
    });
  }

  private async sweep(config: HundredfoldConfig): Promise<void> {
    if (this.stopped) return;
    if (!this.recovered) this.recover(config);
    do {
      this.again = false;
      const optedIn = this.deps.optIns();
      for (const account of weeklyResetAccounts(config).filter((entry) => optedIn.has(entry.key))) {
        if (this.stopped) return;
        await oneResetRun(() => this.consider(config, account)).catch((error: unknown) => {
          logger.warn(`Claude weekly reset on ${account.label} failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    } while (this.again);
  }

  /** Who the account is, when nothing on record already rules a press out. */
  private candidate(account: ResetAccount): string | undefined {
    if (account.profile && !claudeProfileDirExists(account.profile)) return undefined;
    const identity = this.deps.identity(account.profile);
    const ledger = this.deps.readLedger();
    if (!identity || !ledger) return undefined;
    return ledgerRefusal(attemptsFor(ledger, account.key, identity), this.deps.now()) ? undefined : identity;
  }

  /** What a reading fetched for this very question says. One that calls for a press and was not fetched for it is asked again. */
  private async decide(config: HundredfoldConfig, account: ResetAccount, identity: string): Promise<ResetDecision> {
    const first = await this.newReading(config, account, identity);
    if (first.fetched || !first.decision.press) return first.decision;
    await new Promise((resolve) => setTimeout(resolve, this.deps.usageCopyMs));
    const second = await this.newReading(config, account, identity);
    return second.fetched ? second.decision : { press: false, why: "the CLI gave no newly fetched reading" };
  }

  private async newReading(config: HundredfoldConfig, account: ResetAccount, identity: string): Promise<{ decision: ResetDecision; fetched: boolean }> {
    const askedAt = this.deps.now();
    const decision = readingDecision(usageForReset(await this.deps.readUsage(config, account.profile)), this.deps.now());
    const fetchedAt = this.deps.fetchedAt(account.profile, identity);
    return { decision, fetched: fetchedAt !== undefined && fetchedAt >= askedAt };
  }

  private async consider(config: HundredfoldConfig, account: ResetAccount): Promise<void> {
    const identity = this.candidate(account);
    if (!identity) return;
    const decision = await this.decide(config, account, identity);
    if (!decision.press) return logger.debug(`Claude weekly reset on ${account.label}: not now (${decision.why})`);
    const run: Run = { config, account, identity, windowResetsAt: decision.windowResetsAt };
    const ledger = this.deps.readLedger();
    if (!ledger || ledgerRefusal(attemptsFor(ledger, account.key, identity), this.deps.now(), run.windowResetsAt)) return;
    this.pressing = account.key;
    try {
      await this.settle(run, await this.deps.press(config, account.profile, () => this.commit(run)));
    } finally {
      this.pressing = undefined;
    }
  }

  /** Puts the attempt on disk. Anything that changed since the reading, or a write that fails, means no press. */
  private commit(run: Run): boolean {
    const now = this.deps.now();
    const ledger = this.deps.readLedger();
    if (this.stopped || !ledger || !this.deps.optIns().has(run.account.key)) return false;
    // The login can be changed while the CLI starts; the account read is the only one that may be pressed.
    if (this.deps.identity(run.account.profile) !== run.identity) return false;
    if (ledgerRefusal(attemptsFor(ledger, run.account.key, run.identity), now, run.windowResetsAt)) return false;
    const attempt = this.attemptOf(run, "submitting");
    ledger.attempts.push(attempt);
    if (!this.save(ledger)) return false;
    run.attempt = attempt;
    return true;
  }

  private attemptOf(run: Run, outcome: LimitResetOutcome, nextAvailableAt?: number): LimitResetAttempt {
    return {
      account: run.account.key, identity: run.identity, at: new Date(this.deps.now()).toISOString(),
      windowResetsAt: new Date(run.windowResetsAt).toISOString(), outcome,
      ...(nextAvailableAt === undefined ? {} : { nextAvailableAt: new Date(nextAvailableAt).toISOString() }),
    };
  }

  private save(ledger: LimitResetLedger): boolean {
    try {
      this.deps.writeLedger(ledger);
      return true;
    } catch (error) {
      logger.warn(`Claude weekly reset: could not write its record: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** The outcome, written over the attempt's `submitting` entry, or added when the run stopped before that. */
  private record(run: Run, outcome: LimitResetOutcome, nextAvailableAt?: number): void {
    const ledger = this.deps.readLedger();
    if (!ledger) return;
    const entry = this.attemptOf(run, outcome, nextAvailableAt);
    const at = ledger.attempts.findIndex((a) => a.account === entry.account && a.at === run.attempt?.at);
    if (at < 0) ledger.attempts.push(entry);
    else ledger.attempts[at] = { ...entry, at: run.attempt!.at };
    this.save(ledger);
  }

  private async settle(run: Run, result: PressResult): Promise<void> {
    logger.info(`Claude weekly reset on ${run.account.label}: ${result.kind}${result.entered ? " (Enter sent)" : ""}`);
    if (result.kind === "entered") return this.prove(run, "uncertain", result.answer);
    // A question after Enter: the reading still says whether the reset went through.
    if (result.kind === "needs-person" && result.entered) return this.prove(run, "needs-person");
    // Declined: another reading of the record already covers it. Failed: nothing was sent, so a later refresh may try.
    if (result.kind === "declined") return;
    if (result.kind === "failed") return this.withdraw(run);
    if (result.kind === "not-offered" || result.kind === "unrecognised") {
      this.record(run, result.kind);
      return this.tellNotEntered(run, result.kind);
    }
    this.record(run, "needs-person");
    if (result.kind === "one-off") return this.deps.notify(oneOffNotice(run.account.label, result.offer), () => {});
    this.tell("needs-person", run.account.label);
  }

  /** The CLI went away between the record and the key: nothing was sent, so the record goes too. */
  private withdraw(run: Run): void {
    const ledger = this.deps.readLedger();
    if (!ledger || !run.attempt) return;
    ledger.attempts = ledger.attempts.filter((a) => !(a.account === run.attempt!.account && a.at === run.attempt!.at));
    this.save(ledger);
  }

  /** `unproven`: what the attempt is left as when no reading shows the reset. */
  private async prove(run: Run, unproven: "uncertain" | "needs-person", answer?: string): Promise<void> {
    const proof = await this.provingReading(run);
    const now = this.deps.now();
    const stated = answer === undefined ? undefined : statedNextAvailable(answer, now);
    if (!proof) {
      this.record(run, unproven, stated);
      return this.tell(unproven === "needs-person" ? "needs-person-entered" : "uncertain", run.account.label);
    }
    this.record(run, "used", stated ?? now + NEXT_AVAILABLE_DEFAULT_MS);
    this.tell("used", run.account.label);
    await this.deps.cleared(run.config, run.account, proof.rateLimits, proof.askedAtMs);
  }

  /** The first reading after the press that shows the reset, if any of a few does, and when it was asked for. */
  private async provingReading(run: Run): Promise<{ rateLimits: JsonRecord; askedAtMs: number } | undefined> {
    for (const wait of this.deps.proofDelaysMs) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      const askedAtMs = this.deps.now();
      const rateLimits = await this.deps.readUsage(run.config, run.account.profile).catch(() => undefined);
      // Signed in to another Claude account since the press: what it reads says nothing of the one pressed.
      if (this.deps.identity(run.account.profile) !== run.identity) continue;
      const usage: UsageForReset | undefined = usageForReset(rateLimits);
      if (rateLimits && provesReset(usage, run.windowResetsAt)) return { rateLimits, askedAtMs };
    }
    return undefined;
  }

  private tell(notice: Notice, label: string, onResult: (sent: boolean) => void = () => {}): void {
    this.deps.notify(NOTICES[notice](label), onResult);
  }

  /** At most once a week per account, counted from a notice that was delivered. */
  private tellNotEntered(run: Run, why: "not-offered" | "unrecognised"): void {
    const told = this.deps.readLedger()?.notOfferedToldAt[run.account.key];
    if (told && this.deps.now() - Date.parse(told) < NOT_OFFERED_NOTICE_MS) return;
    this.tell(why, run.account.label, (sent) => {
      const ledger = sent ? this.deps.readLedger() : undefined;
      if (!ledger) return;
      ledger.notOfferedToldAt[run.account.key] = new Date(this.deps.now()).toISOString();
      this.save(ledger);
    });
  }
}

export const claudeWeeklyReset = new ClaudeWeeklyReset();
