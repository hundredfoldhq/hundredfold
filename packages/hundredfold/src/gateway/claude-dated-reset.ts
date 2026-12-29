import { pressDatedReset, type DatedPressInput, type DatedPressResult } from "../engines/claude-limit-reset-press.js";
import { savedForALimitDay, type ResetOffer } from "../engines/claude-limit-reset-screen.js";
import { notifyOperatorChannel } from "../sessions/operator-notification.js";
import {
  attemptedBefore, datedUsage, dueUse, expireResets, fiveHourUnder, HELD_BACK_KEY, holdOn, LAST_STRETCH_MS, LOOK_UNDER_PERCENT, mergeFound, provesUse, sameDay,
  sameReset, TOO_LATE_MS, USE_UNDER_PERCENT, type Baseline, type DatedUsage,
} from "../shared/claude-dated-reset-rules.js";
import {
  changeDatedResets, readDatedResets, type DatedAccount, type DatedReset, type DatedResetRecord,
} from "../shared/claude-dated-reset-store.js";
import { claudeProfileDirExists, type ClaudeProfile } from "../shared/claude-profile.js";
import { claudeIdentity, weeklyResetAccounts, type ResetAccount } from "../shared/claude-weekly-reset-accounts.js";
import { attemptsFor, triedInWindow } from "../shared/claude-weekly-reset-rules.js";
import { readWeeklyResetLedger } from "../shared/claude-weekly-reset-store.js";
import type { JsonRecord } from "../shared/engine-limits-util.js";
import { logger } from "../shared/logger.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { readClaudeUsageState } from "../shared/usageAwareness.js";
import {
  BLOCKED_KEY, blockedNotice, described, heldBackNotice, HOLD_REASONS, NOT_AS_EXPECTED, NOTICES, RUN_REASONS, TOO_SLOW, WEEKLY_IN_DOUBT,
  WEEKLY_HOLDS, WEEKLY_UNREADABLE, weeklySpentNotice, type Notice,
} from "./claude-dated-reset-notices.js";
import { DatedResetReminders, latestSample, type ReminderDeps } from "./claude-dated-reset-reminders.js";
import { oneResetRun } from "./claude-limit-reset-lock.js";
import {
  CLI_USAGE_COPY_MS, clearLimitRecords, PROOF_AFTER_MS, readUsageNow, recordWeeklySpentElsewhere, resetTerminal, usageFetchedAt,
} from "./claude-weekly-reset.js";

/**
 * One-off limit resets with a use-by date (docs/usage-limits.md): reminding of the ones held, and, for accounts the
 * operator switched it on for, finding them in Claude Code and using them at the last minute.
 *
 * It runs after the limits refresh and when a turn finds an account at its limit; it has no timer of its own. The
 * command is opened only straight after a newly fetched reading with the 5-hour window well under its limit.
 */

export interface DatedResetDeps extends ReminderDeps {
  identity: typeof claudeIdentity;
  readUsage: typeof readUsageNow;
  fetchedAt: typeof usageFetchedAt;
  /** How long to wait out a copy the CLI answered from. */
  usageCopyMs: number;
  press: (config: HundredfoldConfig, profile: ClaudeProfile, input: Pick<DatedPressInput, "mayOpen" | "confirm">) => Promise<DatedPressResult>;
  cleared: typeof clearLimitRecords;
  /** Waits before each reading taken to prove a use. */
  proofDelaysMs: readonly number[];
}

const DEFAULT_DEPS: DatedResetDeps = {
  now: Date.now,
  identity: claudeIdentity,
  readUsage: readUsageNow,
  fetchedAt: usageFetchedAt,
  usageCopyMs: CLI_USAGE_COPY_MS,
  press: (config, profile, input) => pressDatedReset({ ...resetTerminal(config, profile), ...input }),
  cleared: clearLimitRecords,
  notify: (message, onResult) => notifyOperatorChannel(message, onResult),
  sample: latestSample,
  proofDelaysMs: [PROOF_AFTER_MS, 20_000, 30_000],
};

/** The command is opened to look for resets at most this often, and for one that is due no more often than the second. */
const FIND_EVERY_MS = 24 * 60 * 60_000;
const BETWEEN_RUNS_MS = 10 * 60_000;
/** After a run that could not ask about a due reset, and with no use-by date close, it is left this long. */
const AFTER_REFUSAL_MS = 60 * 60_000;
const NEVER = "1970-01-01T00:00:00.000Z";
/** A reading older than this is not opened on: other work can fill the 5-hour window in little time. */
const OPEN_WITHIN_MS = 60_000;
/** Nor is Yes said on one older than this. */
const ANSWER_WITHIN_MS = 2 * 60_000;
const FIVE_HOURS_MS = 5 * 60 * 60_000;

interface Reading {
  usage: DatedUsage;
  askedAt: number;
}

/** One account's run of the command. */
interface Run {
  config: HundredfoldConfig;
  account: ResetAccount;
  identity: string;
  reading: Reading;
  /** The held resets this reading calls for using. */
  due: DatedReset[];
  /** The one the confirmation on screen is for, and its limits as they stood. */
  picked?: { reset: DatedReset; before: Baseline[] };
  /** When the attempt on record was made. */
  attemptedAt?: string;
  /** The reading was too old by the time the command, or its Yes, could be entered. */
  tooSlow?: boolean;
  /** Entering the command may have used the weekly reset. */
  weeklyInDoubt?: boolean;
}

/** Why a held reset was not used on this look, or undefined when nothing stood in its way. */
type Why = (reset: DatedReset) => string | undefined;

const heldOn = (record: DatedResetRecord, account: string): DatedReset[] =>
  record.resets.filter((reset) => reset.account === account && reset.state === "held");

/** Whether it is worth opening the command for a held reset, `sinceRun` after it was last opened. */
function mayTryUse(record: DatedResetRecord, account: string, now: number, sinceRun: number): boolean {
  const held = heldOn(record, account);
  const settings = record.accounts[account]!;
  if (held.length === 0 || sinceRun < BETWEEN_RUNS_MS) return false;
  // In a reset's last stretch one answer is not believed for long: a command can be missing once.
  if (held.some((reset) => Date.parse(reset.useBy) - now < LAST_STRETCH_MS)) return true;
  // A login that does not offer them is otherwise looked at again by the daily look alone.
  return settings.offered !== "no" && now - Date.parse(settings.refusedAt ?? NEVER) >= AFTER_REFUSAL_MS;
}

const windowResetsAt = ({ five_hour: { resets } }: DatedUsage): number | undefined => (resets.length > 0 ? Math.min(...resets) : undefined);

/**
 * Why the command stays shut whatever is due: an answer in this 5-hour window that may have been the weekly reset going.
 * If it was not, opening it again could spend it.
 */
function weeklyInDoubt(account: string, identity: string, usage: DatedUsage, now: number): string | undefined {
  const ledger = readWeeklyResetLedger();
  if (!ledger) return WEEKLY_UNREADABLE;
  const doubtful = attemptsFor(ledger, account, identity).filter((attempt) => attempt.outcome === "uncertain");
  return triedInWindow(doubtful, now, windowResetsAt(usage)) ? WEEKLY_IN_DOUBT : undefined;
}

/** A turn has found the account at its limit since the reading was asked for. */
function limitedSince(account: string, askedAt: number): boolean {
  const limitedAt = readClaudeUsageState(account).lastRateLimitAt;
  return limitedAt !== undefined && Date.parse(limitedAt) >= askedAt;
}

export class ClaudeDatedResets {
  private readonly deps: DatedResetDeps;
  private readonly reminders: DatedResetReminders;
  private running: Promise<void> | undefined;
  private again = false;
  private recovered = false;
  private toldUnreadable = false;
  /** Per Claude account, until when a weekly reset in doubt that could not be put on record keeps the command shut. */
  private readonly unrecordedDoubt = new Map<string, number>();
  /** The gateway is stopping: nothing further is used, as its proof would never be read. */
  private stopped = false;

  constructor(deps: Partial<DatedResetDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
    this.reminders = new DatedResetReminders(this.deps);
  }

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Sends what is due to be told. Opens nothing. */
  remind(config: HundredfoldConfig): void {
    this.reminders.send(config);
  }

  /** A call made while a run is out gets one more look after it, never a second run. */
  evaluate(config: HundredfoldConfig): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.sweep(config).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async sweep(config: HundredfoldConfig): Promise<void> {
    if (this.stopped) return;
    if (!readDatedResets()) return this.tellUnreadable();
    if (!this.recovered) this.recover(config);
    do {
      this.again = false;
      changeDatedResets((record) => expireResets(record, this.deps.now()));
      this.remind(config);
      for (const account of weeklyResetAccounts(config).filter((entry) => readDatedResets()?.accounts[entry.key]?.autoUse)) {
        if (this.stopped) return;
        await oneResetRun(() => this.consider(config, account)).catch((error: unknown) => {
          logger.warn(`Claude one-off reset on ${account.label} failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    } while (this.again);
  }

  private tellUnreadable(): void {
    const message = "Claude one-off resets: the record cannot be read, so none are tracked, reminded of or used. See docs/usage-limits.md.";
    logger.warn(message);
    if (this.toldUnreadable) return;
    this.toldUnreadable = true;
    this.deps.notify(message, (sent) => { this.toldUnreadable = sent; });
  }

  /**
   * An attempt still marked as going in, when nothing here is pressing, was cut off by a stop: whether it went in is
   * not known. Run before this process's first look, which is after boot, when the operator can be told.
   */
  private recover(config: HundredfoldConfig): void {
    this.recovered = true;
    const lost: DatedReset[] = [];
    changeDatedResets((record) => {
      const cut = record.attempts.filter((attempt) => attempt.outcome === "submitting");
      for (const attempt of cut) {
        attempt.outcome = "uncertain";
        const reset = record.resets.find((each) => each.id === attempt.resetId);
        if (!reset) continue;
        reset.state = "uncertain";
        lost.push(reset);
      }
      return cut.length > 0;
    });
    const labels = new Map(weeklyResetAccounts(config).map((account) => [account.key, account.label]));
    for (const reset of lost) this.tell("uncertain", reset, labels.get(reset.account) ?? reset.account);
  }

  /** What is worth opening the command for now: a look for resets, or held ones that may be due. */
  private wanted(account: ResetAccount, now: number): { find: boolean; use: boolean } | undefined {
    const record = readDatedResets();
    const settings = record?.accounts[account.key];
    if (!record || !settings?.autoUse) return undefined;
    const sinceRun = now - Date.parse(settings.ranAt ?? NEVER);
    const find = sinceRun >= FIND_EVERY_MS;
    const use = mayTryUse(record, account.key, now, sinceRun);
    return find || use ? { find, use } : undefined;
  }

  private dueNow(account: ResetAccount, identity: string, usage: DatedUsage): DatedReset[] {
    const record = readDatedResets();
    const now = this.deps.now();
    if (!record) return [];
    return heldOn(record, account.key).filter((reset) => dueUse(reset, usage, now).length > 0 && !attemptedBefore(record.attempts, identity, reset));
  }

  private async consider(config: HundredfoldConfig, account: ResetAccount): Promise<void> {
    const wanted = this.wanted(account, this.deps.now());
    if (wanted) this.tellHeldBack(account, await this.look(config, account, wanted));
  }

  /** Looks, and uses what is due; answers why anything still held was not used. */
  private async look(config: HundredfoldConfig, account: ResetAccount, wanted: { find: boolean; use: boolean }): Promise<Why> {
    // A named profile whose directory is gone is never created by looking at it.
    const gone = account.profile && !claudeProfileDirExists(account.profile);
    const identity = gone ? undefined : this.deps.identity(account.profile);
    if (!identity) return () => "Claude Code's login for it could not be read";
    const dueFor = (usage: DatedUsage): DatedReset[] => (wanted.use ? this.dueNow(account, identity, usage) : []);
    const inDoubt = (usage: DatedUsage): string | undefined => {
      const now = this.deps.now();
      return (this.unrecordedDoubt.get(identity) ?? 0) > now ? WEEKLY_IN_DOUBT : weeklyInDoubt(account.key, identity, usage, now);
    };
    const opensOn = (usage: DatedUsage): boolean => {
      if (inDoubt(usage)) return false;
      return dueFor(usage).length > 0 ? fiveHourUnder(usage, USE_UNDER_PERCENT) : wanted.find && fiveHourUnder(usage, LOOK_UNDER_PERCENT);
    };
    const { usage, reading } = await this.fetchedReading(config, account, identity, opensOn);
    if (!usage) return () => HOLD_REASONS["usage-unknown"];
    const held: Why = (reset) => this.holdReason(identity, reset, usage);
    const due = dueFor(usage);
    const isDue = (reset: DatedReset): boolean => due.some((each) => each.id === reset.id);
    if (!reading) return (reset) => held(reset) ?? (isDue(reset) ? inDoubt(usage) ?? "no newly taken usage reading could be had" : undefined);
    const run: Run = { config, account, identity, reading, due };
    const result = await this.run(run);
    const left = result && (inDoubt(usage) ?? (run.tooSlow ? TOO_SLOW : RUN_REASONS[result]));
    return (reset) => (isDue(reset) ? left : held(reset));
  }

  private holdReason(identity: string, reset: DatedReset, usage: DatedUsage): string | undefined {
    const record = readDatedResets();
    if (record && attemptedBefore(record.attempts, identity, reset)) return "it was already tried once";
    const hold = holdOn(reset, usage, this.deps.now());
    return hold && HOLD_REASONS[hold];
  }

  /**
   * Once per reset: automatic use is not taking it, and why. In its last stretch; at once for a due one that the weekly
   * reset keeps waiting, as that can last past its use-by date.
   */
  private tellHeldBack(account: ResetAccount, why: Why): void {
    const record = readDatedResets();
    if (!record?.accounts[account.key]?.autoUse) return;
    for (const reset of heldOn(record, account.key)) {
      const remaining = Date.parse(reset.useBy) - this.deps.now();
      if (remaining <= TOO_LATE_MS || reset.reminded.includes(HELD_BACK_KEY)) continue;
      const reason = why(reset);
      if (reason && (remaining < LAST_STRETCH_MS || WEEKLY_HOLDS.includes(reason))) this.tellOnce(reset, HELD_BACK_KEY, heldBackNotice(described(reset), account.label, reason));
    }
  }

  private async newReading(config: HundredfoldConfig, account: ResetAccount, identity: string): Promise<{ reading?: Reading; fetched: boolean }> {
    const askedAt = this.deps.now();
    const usage = datedUsage(await this.deps.readUsage(config, account.profile).catch(() => undefined));
    const fetchedAt = this.deps.fetchedAt(account.profile, identity);
    return { ...(usage ? { reading: { usage, askedAt } } : {}), fetched: fetchedAt !== undefined && fetchedAt >= askedAt };
  }

  /**
   * `usage`: the last one read. `reading`: set when the command may be opened on it, which takes one fetched for this
   * very question; a copy the CLI answered from is waited out, when it gives reason to.
   */
  private async fetchedReading(
    config: HundredfoldConfig, account: ResetAccount, identity: string, opensOn: (usage: DatedUsage) => boolean,
  ): Promise<{ usage?: DatedUsage; reading?: Reading }> {
    let answer = await this.newReading(config, account, identity);
    if (answer.reading && !answer.fetched && opensOn(answer.reading.usage)) {
      await new Promise((resolve) => setTimeout(resolve, this.deps.usageCopyMs));
      answer = await this.newReading(config, account, identity);
    }
    const { reading, fetched } = answer;
    return { usage: reading?.usage, ...(reading && fetched && opensOn(reading.usage) ? { reading } : {}) };
  }

  private note(account: string, change: Partial<DatedAccount>): boolean {
    return changeDatedResets((record) => { record.accounts[account] = { ...record.accounts[account], ...change }; });
  }

  private async run(run: Run): Promise<DatedPressResult["kind"] | undefined> {
    // On record before the terminal opens, so that nothing that goes wrong opens one again at once.
    if (this.stopped || !this.note(run.account.key, { ranAt: new Date(this.deps.now()).toISOString() })) return undefined;
    const result = await this.deps.press(run.config, run.account.profile, {
      mayOpen: (answering) => this.mayOpen(run, answering),
      ...(run.due.length > 0 ? { confirm: { accepts: (offer) => this.accepts(run, offer), commit: (offer) => this.commit(run, offer) } } : {}),
    });
    logger.info(`Claude one-off reset on ${run.account.label}: ${result.kind}`);
    if (!result.entered && run.attemptedAt) this.withdraw(run);
    this.noteWeeklySpent(run, result);
    // Declined for anything else (the switch, the login, a limit reached), what changed decides the next look by itself.
    if (run.tooSlow && !result.entered) this.couldNotAsk(run, TOO_SLOW);
    else await this.settle(run, result);
    return result.kind;
  }

  /** Puts on record, and tells of, a weekly reset that entering the command used or may have. */
  private noteWeeklySpent(run: Run, result: DatedPressResult): void {
    const outcome = "weekly" in result ? result.weekly : undefined;
    if (!outcome) return;
    const answer = "answer" in result ? result.answer : undefined;
    const { account, identity, reading } = run;
    run.weeklyInDoubt = outcome === "uncertain";
    const written = recordWeeklySpentElsewhere({
      account: account.key, identity, windowResetsAt: windowResetsAt(reading.usage) ?? this.deps.now() + FIVE_HOURS_MS, outcome, answer,
    });
    if (!written) {
      logger.warn(`Claude one-off reset on ${account.label}: the weekly reset's record could not be written`);
      if (run.weeklyInDoubt) this.unrecordedDoubt.set(identity, this.deps.now() + FIVE_HOURS_MS);
    }
    this.deps.notify(weeklySpentNotice[outcome](account.label), () => {});
  }

  private tooOld({ askedAt }: Reading, answering: boolean): boolean {
    return this.deps.now() - askedAt > (answering ? ANSWER_WITHIN_MS : OPEN_WITHIN_MS);
  }

  /** Whether the 5-hour window can still be taken to be well under its limit; `answering` asks for the Yes. */
  private mayOpen(run: Run, answering = false): boolean {
    const { account, identity, reading, due } = run;
    if (this.stopped || !readDatedResets()?.accounts[account.key]?.autoUse || this.deps.identity(account.profile) !== identity) return false;
    if (this.tooOld(reading, answering)) {
      run.tooSlow = true;
      return false;
    }
    const under = due.length > 0 ? USE_UNDER_PERCENT : LOOK_UNDER_PERCENT;
    return fiveHourUnder(reading.usage, under) && !limitedSince(account.key, reading.askedAt);
  }

  /** The reset on screen is one that is due, and still is by the time Claude Code states for it. */
  private accepts(run: Run, offer: ResetOffer): boolean {
    for (const reset of run.due.filter((each) => sameReset(each, offer))) {
      const stated = { ...reset, useBy: new Date(offer.useBy).toISOString(), needsLimit: false };
      const before = dueUse(stated, run.reading.usage, this.deps.now());
      if (before.length === 0) continue;
      run.picked = { reset: stated, before };
      return true;
    }
    return false;
  }

  /** Puts the attempt on disk. Anything that changed since the reading, or a write that fails, means no use. */
  private commit(run: Run, offer: ResetOffer): boolean {
    const picked = run.picked;
    if (!picked || !this.mayOpen(run, true)) return false;
    const at = new Date(this.deps.now()).toISOString();
    const { account, identity } = run;
    const written = changeDatedResets((record) => {
      const held = record.resets.find((reset) => reset.id === picked.reset.id);
      if (held?.state !== "held" || attemptedBefore(record.attempts, identity, held)) return false;
      record.attempts.push({
        account: account.key, identity, resetId: held.id, kind: offer.kind, useBy: picked.reset.useBy, at, outcome: "submitting",
      });
    });
    if (written) run.attemptedAt = at;
    return written;
  }

  /** The run ended between the record and the key: nothing was sent, so the record goes too. */
  private withdraw(run: Run): void {
    changeDatedResets((record) => {
      record.attempts = record.attempts.filter((attempt) => !(attempt.account === run.account.key && attempt.at === run.attemptedAt));
    });
  }

  /** The command was there with one-off resets switched on; `offer` is what it asked about, when it did. */
  private sawOffered(run: Run, offer?: ResetOffer): void {
    const now = this.deps.now();
    changeDatedResets((record) => {
      record.accounts[run.account.key] = { ...record.accounts[run.account.key], offered: "yes", checkedAt: new Date(now).toISOString() };
      if (offer) mergeFound(record, run.account.key, offer, now);
    });
  }

  private async settle(run: Run, result: DatedPressResult): Promise<void> {
    switch (result.kind) {
      case "offered":
        return this.sawOffered(run, result.offer);
      case "mismatch":
        this.sawOffered(run, result.offer);
        // The same reset at another time was only corrected; anything else leaves the due ones to a person.
        if (!run.due.some((reset) => sameReset(reset, result.offer))) this.leaveToAPerson(run);
        return;
      case "entered":
        this.sawOffered(run, result.offer);
        return this.prove(run);
      case "answered":
        this.sawOffered(run);
        this.backOff(run);
        return this.noteNeedsLimit(run, result.answer);
      case "needs-person":
        logger.warn(`Claude one-off reset on ${run.account.label}: stopped at a screen that was not recognised`);
        return this.leaveToAPerson(run);
      case "not-offered":
        this.note(run.account.key, { offered: "no", checkedAt: new Date(this.deps.now()).toISOString() });
        return;
      case "unrecognised":
      case "failed":
        logger.warn(`Claude one-off reset on ${run.account.label}: /limit-reset did not come up as expected (${result.kind})`);
        return this.couldNotAsk(run, NOT_AS_EXPECTED);
    }
  }

  /** A run for a due reset that could not ask about it: the next waits, unless the use-by date is close. */
  private backOff(run: Run): void {
    if (run.due.length > 0) this.note(run.account.key, { refusedAt: new Date(this.deps.now()).toISOString() });
  }

  /**
   * A due reset that could not be asked about is told of once. In its last stretch, and with the weekly reset in doubt,
   * `tellHeldBack` does that instead.
   */
  private couldNotAsk(run: Run, why: string): void {
    this.backOff(run);
    if (run.weeklyInDoubt) return;
    for (const due of run.due) {
      if (due.reminded.includes(BLOCKED_KEY) || Date.parse(due.useBy) - this.deps.now() < LAST_STRETCH_MS) continue;
      this.tellOnce(due, BLOCKED_KEY, blockedNotice(described(due), run.account.label, why));
    }
  }

  /** Sends a notice about a reset and, once it is delivered, notes that it was. */
  private tellOnce(about: DatedReset, key: string, message: string): void {
    this.deps.notify(message, (sent) => {
      if (!sent) return;
      changeDatedResets((record) => {
        const reset = record.resets.find((each) => each.id === about.id);
        if (!reset) return false;
        reset.reminded = [...new Set([...reset.reminded, key])];
      });
    });
  }

  private leaveToAPerson(run: Run): void {
    const left: DatedReset[] = [];
    changeDatedResets((record) => {
      for (const reset of record.resets.filter((each) => each.state === "held" && run.due.some((due) => due.id === each.id))) {
        reset.state = "needs-person";
        left.push(reset);
      }
      return left.length > 0;
    });
    for (const reset of left) this.tell("needs-person", reset, run.account.label);
  }

  /** `saved for when you reach a usage limit` names a day and no kind, so it marks only the one reset held for that day. */
  private noteNeedsLimit(run: Run, answer: string): void {
    const day = savedForALimitDay(answer, this.deps.now());
    if (day === undefined) return;
    changeDatedResets((record) => {
      const held = record.resets.filter((reset) => reset.account === run.account.key && reset.state === "held" && sameDay(Date.parse(reset.useBy), day));
      if (held.length !== 1) return false;
      held[0].needsLimit = true;
    });
  }

  /** The first reading after the use that shows it, if any of a few does, and when it was asked for. */
  private async provingReading(run: Run, before: Baseline[]): Promise<{ rateLimits: JsonRecord; askedAt: number } | undefined> {
    for (const wait of this.deps.proofDelaysMs) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      const askedAt = this.deps.now();
      const rateLimits = await this.deps.readUsage(run.config, run.account.profile).catch(() => undefined);
      // Signed in to another Claude account since: what it reads says nothing of the one used.
      if (this.deps.identity(run.account.profile) !== run.identity) continue;
      if (rateLimits && provesUse(datedUsage(rateLimits), before, askedAt)) return { rateLimits, askedAt };
    }
    return undefined;
  }

  private async prove(run: Run): Promise<void> {
    const { reset, before } = run.picked!;
    const proof = await this.provingReading(run, before);
    const outcome = proof ? "used" : "uncertain";
    const twins = proof ? this.signedInAs(run) : [];
    changeDatedResets((record) => this.conclude(record, run, outcome, twins));
    this.tell(proof ? "used" : "uncertain", reset, run.account.label);
    if (proof) await this.deps.cleared(run.config, run.account, proof.rateLimits, proof.askedAt);
  }

  /** The other account keys signed in to the Claude account this run used. */
  private signedInAs(run: Run): string[] {
    return weeklyResetAccounts(run.config)
      .filter((account) => account.key !== run.account.key && this.deps.identity(account.profile) === run.identity)
      .map((account) => account.key);
  }

  private conclude(record: DatedResetRecord, run: Run, outcome: "used" | "uncertain", twins: string[]): void {
    const attempt = record.attempts.find((each) => each.account === run.account.key && each.at === run.attemptedAt);
    if (attempt) attempt.outcome = outcome;
    const reset = record.resets.find((each) => each.id === run.picked!.reset.id);
    if (reset) reset.state = outcome;
    // One Claude account holds one of it, however many keys it was recorded under.
    const used = { kind: run.picked!.reset.kind, useBy: Date.parse(run.picked!.reset.useBy) };
    for (const account of twins) {
      const same = record.resets.filter((each) => each.account === account && sameReset(each, used));
      const one = same.find((each) => each.state === "held") ?? same.find((each) => each.state === "needs-person");
      if (one) one.state = "used";
    }
  }

  private tell(kind: Notice, reset: DatedReset, label: string): void {
    this.deps.notify(NOTICES[kind](described(reset), label), () => {});
  }
}

export const claudeDatedResets = new ClaudeDatedResets();
