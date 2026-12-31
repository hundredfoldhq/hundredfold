import { checkMemberTurn, tellOwnersOnce, type TurnRefusal, whyRunSkipped } from "../../sessions/held/allowance-check.js";
import { monthOfPerson } from "../../sessions/held/allowance-month.js";
import { standingOf } from "../../sessions/held/standing.js";
import { heldRunVerdict, VERSION_UNREADABLE, type HeldRunVerdict } from "../../sessions/held/turn-gate.js";
import { TRY_LATER } from "../../sessions/held/failure.js";
import { TOOLS_NOT_ATTACHED } from "../../sessions/held/handover.js";
import { onGateSettled, retryDelayMs, NOT_AVAILABLE } from "../../sessions/held/version-gate.js";
import { createHash } from "node:crypto";
import { getUserById } from "../../accounts/users.js";
import type { HookActor } from "../../board-hooks/types.js";
import { getSession } from "../../sessions/registry.js";
import { addLateTurnCostListener, addSessionSettledListener } from "../../sessions/settled-listeners.js";
import { notifyOperatorChannel } from "../../sessions/operator-notification.js";
import { calendarOn } from "../../shared/calendar-config.js";
import { initDb } from "../../shared/db.js";
import { logger } from "../../shared/logger.js";
import type { HundredfoldConfig, Session } from "../../shared/types.js";
import { addWorkItemEventFollower } from "../../work-items/board-event-tap.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { getWorkItem, type WorkItemEvent } from "../../work-items/store.js";
import { isPlaced } from "../apply.js";
import { CauseLedger, forgetCauses, returnRunCauses, startRunCauses } from "../causes.js";
import { ownerIsActive } from "../owner-active.js";
import { runAtRisk } from "../privacy/calendar-replies.js";
import { routeNotice } from "../privacy/notice.js";
import { onCalendarChanges, type ChangeAuthor, type CalendarChange, type CommittedSet } from "../changes.js";
import { causeOfEvent, causeOfSet } from "../hooks/actor.js";
import { listBlocks } from "../placement-store.js";
import type { CalendarRepair } from "../repair-service.js";
import { CalendarError } from "../request.js";
import { buildSnapshot } from "../snapshot.js";
import { ownerTimeZone } from "../store.js";
import { readScheduleFields, scheduleOwnerOf } from "../todo-schedule.js";
import type { Notify } from "../warnings.js";
import { movedAwaySince, MOVED_AWAY } from "../bring-over-record.js";
import { ownerSettings } from "./config.js";
import { isCalendarRunSession, RUN_SESSION_KEY_PREFIX } from "./confine.js";
import { runContext, runReader } from "./context.js";
import { earlierReasons } from "./earlier-words.js";
import { fingerprintOf } from "./fingerprint.js";
import {
  checkConfig, dailyLimit, DEFAULT_CONCURRENCY, DEFAULT_DEADLINE_MIN, monthlyLimit, overCap, periodStarts, resolveRunner,
  runnerRefusal, unpricedProblem, type ConfigCheck, type JobOverrides, type Runner,
} from "./gates.js";
import { scheduleNewPersonalTodo } from "./new-todo.js";
import { spawnInput, type Spawn } from "./session.js";
import {
  enabledOwners, insertRun, lastAppliedRun, lastSettledRun, readRun, requestedOwners, runningRun, runningRuns,
  runsOfSession, setRunRequested, skippedSince, updateRun, type CalendarRun, type StoredFailReason, type ProposedChange,
  type RunPatch, type RunTrigger, type SkipReason,
} from "./store.js";
import { applyRunChanges, isBlockImage } from "./submit.js";
import type { Placing } from "../put-back.js";
import { previewUndo, undoRun, type Undone } from "./undo.js";
import { checkChanges } from "./validate.js";

/**
 * Scheduler runs (plan §3): what starts one, what stops one from starting, the one open run per calendar, and what
 * closes it. The `calendar_runs` row is the lock and the record; the timers here only decide when to look again.
 */

/** Triggers wait this long, so several changes make one run (FR-054). */
export const RUN_QUIET_MS = 2 * 60_000;
/** The hourly tick spreads calendars over this long when there are more of them than may run at once. */
export const STAGGER_MS = 10 * 60_000;
/** Why the session of a run is stopped when its owner's account is deleted. */
const GONE = "The calendar's owner no longer has an account";
/** Why a submit past a closed run is refused. */
const CLOSED = "That run is closed: nothing more is taken from it";

/** `runs_off` is no run's skip reason: with AI runs off nothing is recorded (call C75). */
/** `why`: the run was skipped for a reason its skip reason does not say (a member's allowance), in words for people. */
export type FireResult = { runId: string } | { skipped: SkipReason | "runs_off"; why?: string } | { followUp: true };

export interface CalendarRunsOptions {
  config: () => HundredfoldConfig;
  repair: () => CalendarRepair;
  spawn: Spawn;
  /** Stop a run's session, past its deadline. */
  stopSession(sessionId: string, reason: string): void;
  /** Tell the gateway's listeners a Todo's scheduling fields changed. */
  announce(todoId: string): void;
  /** The `calendar` cron job's own engine, model and effort. */
  job?: () => JobOverrides;
  /** Bring what others put on the calendar up to date before a run is decided. Must not reject. */
  beforeRun?: (owner: string) => Promise<unknown> | undefined;
  notify?: Notify;
  /** When the hourly job next ticks after `now`, or null while it is off. */
  nextTick?: (now: number) => number | null;
  now?: () => number;
  quietMs?: number;
}

/** A run waiting for its moment, and when that is. */
interface Waiting { timer: NodeJS.Timeout; at: number }

export interface SubmitBody {
  changes: ProposedChange[];
  summary: string;
  decidedAgainst: string[];
}

/** A stable place in the hour for each calendar. */
export const staggerOf = (owner: string): number => createHash("sha256").update(owner).digest().readUInt32BE(0) % STAGGER_MS;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What kind of trigger a change set is, or null for one that asks for no run. */
export function triggerOf(set: CommittedSet): RunTrigger | null {
  if (set.source === "placer" || set.source === "run") return null;
  if (set.source === "sync") return "sync";
  for (const change of set.changes) {
    const kind = triggerOfChange(change);
    if (kind) return kind;
  }
  return null;
}

/** A scheduling edit counts on a Todo that is auto-scheduled, or has just stopped being. */
function editTrigger(change: CalendarChange): RunTrigger | null {
  // A meeting made a Todo asks for one as a meeting brought in by a sync does.
  if (change.after?.fromEvent === true) return "sync";
  const touches = change.before?.autoSchedule === true || change.after?.autoSchedule === true;
  return touches || readScheduleFields(initDb(), change.entityId).autoSchedule ? "edit" : null;
}

function triggerOfBusy(change: CalendarChange): RunTrigger {
  const image = change.after ?? change.before;
  if (image?.allDay) return "time_off";
  return [change.before, change.after].some((one) => one?.kind === "block") ? "override" : "busy";
}

function triggerOfChange(change: CalendarChange): RunTrigger | null {
  switch (change.entity) {
    // A Block time is a change to the day, as the override it replaces was.
    case "busy": return triggerOfBusy(change);
    case "override": return "override";
    case "schedule": return "edit";
    case "todo_schedule": return editTrigger(change);
    default: return null;
  }
}

const PLAN_EVENTS: ReadonlySet<string> = new Set(["created", "status_change", "metadata_edited", "person_changed"]);

/** The run a session's key names. */
function runKeyedBy(sessionId: string): CalendarRun | undefined {
  const session = getSession(sessionId);
  const key = session?.sessionKey ?? session?.sourceRef ?? "";
  return key.startsWith(RUN_SESSION_KEY_PREFIX) ? readRun(initDb(), key.slice(RUN_SESSION_KEY_PREFIX.length)) : undefined;
}

export class CalendarRuns {
  /** Calendars waiting out their quiet period, or their place in the hour. */
  private readonly timers = new Map<string, Waiting>();
  private readonly staggered = new Map<string, Waiting>();
  private readonly triggers = new Map<string, RunTrigger>();
  private readonly deadlines = new Map<string, NodeJS.Timeout>();
  /** Each block's version as its run first saw it; a run open across a restart is closed, so memory is enough. */
  private readonly versions = new Map<string, Map<string, number>>();
  /** Whoever the next run of each calendar is for. */
  private readonly causes = new CauseLedger("owed");
  private readonly listeners = new Set<(owner: string) => void>();
  private unsubscribe: Array<() => void> = [];

  constructor(private readonly options: CalendarRunsOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private at(): string {
    return new Date(this.now()).toISOString();
  }

  private enabled(): boolean {
    return calendarOn(this.options.config());
  }

  /** Close what a restart cut off, follow the changes that ask for a run, and take up the runs still owed. */
  start(): void {
    const db = initDb();
    for (const run of runningRuns(db)) {
      updateRun(db, run.id, { status: "interrupted", endedAt: this.at() });
      returnRunCauses(db, run.id);
    }
    this.unsubscribe = [
      onCalendarChanges((set) => this.quietly("a calendar change", () => this.changed(set))),
      addWorkItemEventFollower((event) => this.quietly("a Todo change", () => this.todoChanged(event))),
      addSessionSettledListener((session) => this.quietly("a settled session", () => this.settled(session))),
      addLateTurnCostListener((sessionId) => this.quietly("a late cost", () => this.costed(sessionId))),
      onGateSettled((engine, _version, status, unfinished) => this.quietly("a check of an engine", () => this.checkSettled(engine, status, unfinished))),
    ];
    if (this.enabled()) for (const owner of requestedOwners(db)) this.arm(owner);
  }

  stop(): void {
    for (const stop of this.unsubscribe) stop();
    this.unsubscribe = [];
    for (const timer of this.deadlines.values()) clearTimeout(timer);
    this.deadlines.clear();
    for (const waiting of [this.timers, this.staggered]) {
      for (const { timer } of waiting.values()) clearTimeout(timer);
      waiting.clear();
    }
  }

  /**
   * Hear whenever a calendar's runs read differently: one started, closed, was skipped, undone or costed. A run's
   * record is not a change set, so without this nobody hears of a run that moved nothing. Returns the way to stop.
   */
  onRuns(listener: (owner: string) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private tell(owner: string): void {
    for (const listener of this.listeners) this.quietly("telling of a run", () => listener(owner));
  }

  /** Whether this person has switched AI runs off (call C75). The placer does not ask: placing work costs nothing. */
  private runsOff(owner: string): boolean {
    return !ownerSettings(owner).runs.enabled;
  }

  /** When this calendar's next run is due, as far as is known: a change waiting out its quiet moment, else the hour. */
  nextRunAt(owner: string): string | null {
    const db = initDb();
    if (!this.enabled() || !isPlaced(db, owner, this.options.config()) || this.runsOff(owner)) return null;
    const waiting = [this.timers, this.staggered].flatMap((timers) => timers.get(owner)?.at ?? []);
    const at = waiting.length > 0 ? Math.min(...waiting) : this.nextHourly(owner);
    return at === null ? null : new Date(at).toISOString();
  }

  private nextHourly(owner: string): number | null {
    const tick = ownerSettings(owner).runs.hourly ? this.options.nextTick?.(this.now()) ?? null : null;
    return tick !== null && this.staggers(this.ownersToCheck("hourly").length) ? tick + staggerOf(owner) : tick;
  }

  /** Whose calendars a check goes over: the hourly one leaves out those that switched it off. */
  private ownersToCheck(trigger: "hourly" | "manual"): string[] {
    const db = initDb();
    return enabledOwners(db).filter((owner) => ownerIsActive(db, owner) && !this.runsOff(owner) && (trigger === "manual" || ownerSettings(owner).runs.hourly));
  }

  /** More calendars than may run at once take their places over the first minutes of the hour. */
  private staggers(calendars: number): boolean {
    return calendars > (this.options.config().calendar?.runs?.concurrency ?? DEFAULT_CONCURRENCY);
  }

  private quietly(what: string, act: () => void): void {
    try {
      act();
    } catch (error) {
      logger.warn(`[calendar] the runs could not follow ${what}: ${message(error)}`);
    }
  }

  private changed(set: CommittedSet): void {
    if (!this.enabled()) return;
    const trigger = triggerOf(set);
    if (trigger) this.request(set.owner, trigger, causeOfSet(set));
  }

  private todoChanged(event: WorkItemEvent): void {
    if (!this.enabled() || !PLAN_EVENTS.has(event.kind) || event.actor?.startsWith("run:")) return;
    const db = initDb();
    if (event.kind === "created") scheduleNewPersonalTodo(db, event.workItemId, this.options.config());
    const item = getWorkItem(event.workItemId);
    const fields = item && readScheduleFields(db, item.id);
    if (item && fields?.autoSchedule) this.request(scheduleOwnerOf(fields, item), "edit", causeOfEvent(event));
  }

  /* ── Asking for a run ─────────────────────────────────────────────────────── */

  /** Owe this calendar a run, after a quiet moment. One that is running now is followed up when it closes. `cause` is who asked. */
  request(owner: string, trigger: RunTrigger, cause?: HookActor): void {
    const db = initDb();
    if (!isPlaced(db, owner, this.options.config()) || this.runsOff(owner)) return;
    this.causes.note(owner, cause);
    this.triggers.set(owner, trigger);
    setRunRequested(db, owner, this.at());
    if (!runningRun(db, owner)) this.arm(owner);
  }

  private arm(owner: string, waitMs?: number): void {
    clearTimeout(this.timers.get(owner)?.timer);
    const quietMs = waitMs ?? this.options.quietMs ?? RUN_QUIET_MS;
    const timer = setTimeout(() => {
      this.timers.delete(owner);
      void this.fireQuietly(owner, this.triggers.get(owner) ?? "edit");
    }, quietMs);
    timer.unref?.();
    this.timers.set(owner, { timer, at: this.now() + quietMs });
  }

  private async fireQuietly(owner: string, trigger: RunTrigger): Promise<FireResult | undefined> {
    try {
      return await this.fire(owner, trigger);
    } catch (error) {
      logger.warn(`[calendar] the run for ${owner} failed to start: ${message(error)}`);
      return undefined;
    }
  }

  /** The cron job's tick: one run for each calendar that takes part (FR-052). */
  async tick(trigger: "hourly" | "manual"): Promise<string> {
    if (!this.enabled()) return "the calendar is off";
    const owners = this.ownersToCheck(trigger);
    if (trigger === "hourly" && this.staggers(owners.length)) {
      for (const owner of owners) this.fireLater(owner);
      return `${owners.length} calendars queued over the next ${Math.round(STAGGER_MS / 60_000)} minutes`;
    }
    const results = [];
    for (const owner of owners) results.push(describe(await this.fireQuietly(owner, trigger)));
    return results.length > 0 ? results.join(", ") : this.nothingToCheck();
  }

  /** Why a check found no calendar: none is on, or those that are have switched AI runs off (or, for the hourly one, the hour). */
  private nothingToCheck(): string {
    const db = initDb();
    const on = enabledOwners(db).filter((owner) => ownerIsActive(db, owner));
    if (on.length === 0) return "no calendar is turned on";
    const off = on.filter((owner) => this.runsOff(owner));
    if (off.length === 0) return "the hourly check is off for every calendar that is turned on";
    return off.length === on.length
      ? "AI runs are off for every calendar that is turned on"
      : "no calendar takes part: AI runs, or the hourly check, are off for each one that is turned on";
  }

  private fireLater(owner: string): void {
    clearTimeout(this.staggered.get(owner)?.timer);
    const timer = setTimeout(() => {
      this.staggered.delete(owner);
      void this.fireQuietly(owner, "hourly");
    }, staggerOf(owner));
    timer.unref?.();
    this.staggered.set(owner, { timer, at: this.now() + staggerOf(owner) });
  }

  /** The owner's account is gone: nothing is owed them, and a run in progress is closed and its session stopped. */
  forget(owner: string): void {
    for (const timers of [this.timers, this.staggered]) {
      clearTimeout(timers.get(owner)?.timer);
      timers.delete(owner);
    }
    this.triggers.delete(owner);
    const db = initDb();
    setRunRequested(db, owner, null);
    const run = runningRun(db, owner);
    if (run) this.close(run.id, { status: "interrupted" });
    forgetCauses(db, owner);
    if (run?.sessionId) this.options.stopSession(run.sessionId, GONE);
  }

  /* ── Starting one ─────────────────────────────────────────────────────────── */

  /** A run is decided against the calendar as it is now (FR-054): what comes from outside is read first. */
  private async bringUpToDate(owner: string): Promise<void> {
    if (this.options.beforeRun && isPlaced(initDb(), owner, this.options.config())) await this.options.beforeRun(owner);
  }

  /** Start a run for this calendar now, or record why not. `cause` is who asked, when somebody did. */
  async fire(owner: string, trigger: RunTrigger, cause?: HookActor): Promise<FireResult | undefined> {
    // Every run starts here, so one for a disabled or deleted account is stopped for the timers, the hourly job, a
    // restart and Run now alike; and asked again, since the account may go while the calendar is brought up to date.
    if (!this.enabled() || !ownerIsActive(initDb(), owner)) return undefined;
    // With AI runs off nothing starts and nothing is read for one: not the hourly tick, a change, a restart or Run now.
    if (this.runsOff(owner)) return this.turnedAway(owner);
    this.causes.note(owner, cause);
    await this.bringUpToDate(owner);
    if (!ownerIsActive(initDb(), owner)) return undefined;
    // Asked again: the setting may have changed while the calendar was being brought up to date.
    return this.runsOff(owner) ? this.turnedAway(owner) : this.decide(owner, trigger);
  }

  /** What is owed a calendar whose runs are off is forgotten, and no row is made: nothing was decided. */
  private turnedAway(owner: string): FireResult {
    for (const timers of [this.timers, this.staggered]) {
      clearTimeout(timers.get(owner)?.timer);
      timers.delete(owner);
    }
    this.triggers.delete(owner);
    this.causes.clear(owner);
    setRunRequested(initDb(), owner, null);
    return { skipped: "runs_off" };
  }

  /**
   * From the first check to the row that locks the calendar nothing yields, so two triggers cannot both pass the
   * checks.
   */
  private async decide(owner: string, trigger: RunTrigger): Promise<FireResult | undefined> {
    const db = initDb();
    const config = this.options.config();
    if (!isPlaced(db, owner, config)) return this.skip(owner, trigger, "disabled");
    if (runningRun(db, owner)) {
      setRunRequested(db, owner, this.at());
      return { followUp: true };
    }
    clearTimeout(this.timers.get(owner)?.timer);
    this.timers.delete(owner);
    setRunRequested(db, owner, null);
    const check = checkConfig(config, owner);
    if (check.problems.length > 0) return this.skip(owner, trigger, "config_problem");
    // What has changed is repaired before the run is compared with the last, or shown the calendar.
    this.options.repair().run(owner);
    const { fingerprint, hasWork } = fingerprintOf(db, owner, config);
    if (!hasWork || lastSettledRun(db, owner)?.fingerprint === fingerprint) {
      // What was changed came to nothing, so no later run is on its account.
      this.causes.clear(owner);
      return this.skip(owner, trigger, "unchanged", fingerprint);
    }
    const runner = resolveRunner(config, check.settings, this.options.job?.());
    const held = this.holds(owner, trigger, runner, fingerprint);
    return held ?? this.begin(owner, trigger, runner, check, fingerprint);
  }

  /** Why this calendar's runs are held although its config file has no problem, or null: the operator's to put right. */
  heldProblem(owner: string): string | null {
    // With AI runs off nothing is held: no run is asked for, so the model it would use is no problem yet.
    if (this.runsOff(owner)) return null;
    const config = this.options.config();
    return unpricedProblem(config, resolveRunner(config, checkConfig(config, owner).settings, this.options.job?.()));
  }

  /** The cap, model or engine that holds this run, recorded; undefined when nothing does. */
  private holds(owner: string, trigger: RunTrigger, runner: Runner, fingerprint: string): FireResult | undefined {
    const db = initDb();
    const config = this.options.config();
    const timeZone = ownerTimeZone(db, owner, config);
    const unpriced = unpricedProblem(config, runner);
    if (unpriced) {
      this.tellDaily(owner, "unpriced_model", timeZone, (whose) => `${whose} is not being planned by the scheduler. ${unpriced}`);
      return this.skip(owner, trigger, "unpriced_model", fingerprint);
    }
    const cap = overCap({ db, config, owner, runner, now: this.now(), timeZone });
    const stopped = this.stoppedByAllowance(owner, trigger, runner, cap, fingerprint);
    if (stopped) return stopped;
    if (cap === "concurrency") {
      // It waits its turn: a run that closes takes it up.
      this.triggers.set(owner, trigger);
      setRunRequested(db, owner, this.at());
    } else if (cap) {
      this.tellOverCap(owner, cap, timeZone);
    }
    // A run on a board member's calendar is held: it waits for the check of the engine's version, as it waits for an engine out of allowance.
    const refused = cap ?? (runnerRefusal(config, runner, this.now()) ? "engine_unavailable" : null);
    if (refused) return this.skip(owner, trigger, refused, fingerprint);
    const verdict = standingOf(db, owner) === "member" ? heldRunVerdict(runner.engine, config) : { ok: true as const };
    return verdict.ok ? undefined : this.heldBack(owner, trigger, fingerprint, verdict);
  }

  /**
   * A run held back by the check of its engine's version. While the version is being checked the run stays owed (`setRunRequested`, kept across a
   * restart) and nothing is armed: it starts when the check passes, or is tried again once the wait after an unfinished check is over. A version
   * that cannot be run on clears it. The row says which, in words, and one run that was already said so is not said again.
   */
  private heldBack(owner: string, trigger: RunTrigger, fingerprint: string, verdict: Exclude<HeldRunVerdict, { ok: true }>): FireResult {
    const db = initDb();
    clearTimeout(this.timers.get(owner)?.timer);
    this.timers.delete(owner);
    if (verdict.waits) {
      this.triggers.set(owner, trigger);
      setRunRequested(db, owner, this.at());
      // With no check running the run is asked again for what is left of the wait after an unfinished one (from the check's own record, so a
      // calendar edit or a restart during it neither loses it nor pushes it back); while a check runs it says when it ends.
      if (verdict.waitMs !== undefined) this.arm(owner, Math.max(verdict.waitMs, this.options.quietMs ?? RUN_QUIET_MS));
    } else {
      this.triggers.delete(owner);
      setRunRequested(db, owner, null);
    }
    // A version that failed its check says so; an engine that cannot hold a chat says why, in the words a Start gets.
    const why = heldBackWords(verdict);
    const last = db.prepare("SELECT skip_reason AS reason, summary FROM calendar_runs WHERE owner = ? ORDER BY rowid DESC LIMIT 1").get(owner) as { reason: string | null; summary: string | null } | undefined;
    if (last?.reason === "engine_unavailable" && last.summary === why) return { skipped: "engine_unavailable", why };
    return this.skip(owner, trigger, "engine_unavailable", fingerprint, why);
  }

  /** The board members who are owed a run and have their runs on. */
  private owedMembers(): string[] {
    const db = initDb();
    return requestedOwners(db).filter((owner) => standingOf(db, owner) === "member" && !this.runsOff(owner));
  }

  /**
   * A check of an engine ended: every member's run that is owed is asked again, and what it runs on now decides (a version that failed drops it). Not only
   * the ones that run on this engine: a run held back by it may have been moved to another since, and nothing else would ask it again. One that does run
   * on it waits out the delay after an unfinished check.
   */
  private checkSettled(engine: string, status: "passed" | "failed" | "unfinished", unfinished: number): void {
    if (!this.enabled()) return;
    const config = this.options.config();
    const runsOn = (owner: string): string => resolveRunner(config, checkConfig(config, owner).settings, this.options.job?.()).engine;
    for (const owner of this.owedMembers()) {
      if (status === "unfinished" && runsOn(owner) === engine) this.arm(owner, retryDelayMs(unfinished));
      else this.arm(owner);
    }
  }

  private skip(owner: string, trigger: RunTrigger, reason: SkipReason, fingerprint = "", summary?: string): FireResult {
    const at = this.at();
    insertRun(initDb(), { owner, trigger, status: "skipped", skipReason: reason, fingerprint, startedAt: at, endedAt: at, ...(summary ? { summary } : {}) });
    this.tell(owner);
    return summary ? { skipped: reason, why: summary } : { skipped: reason };
  }

  /**
   * What the owners have allowed a board member's employees stops their scheduler runs too, judged before a run waits for its turn.
   * The run is not started: its row says so with the day it starts again, and the owners are told once in the month. Nothing for a
   * calendar that is not a member's, for a member who was never allowed, or for one within the limit.
   */
  private stoppedByAllowance(owner: string, trigger: RunTrigger, runner: Runner, cap: SkipReason | null, fingerprint: string): FireResult | undefined {
    const db = initDb();
    if ((cap !== null && cap !== "concurrency") || standingOf(db, owner) !== "member") return undefined;
    const refusal = checkMemberTurn(db, this.options.config(), { person: owner, toolset: "calendar-run", engine: runner.engine, model: runner.model, withEmployee: runner.employee !== undefined }, this.now());
    return refusal.ok ? undefined : this.skipForAllowance(db, owner, trigger, refusal, fingerprint);
  }

  private skipForAllowance(db: ReturnType<typeof initDb>, owner: string, trigger: RunTrigger, refusal: TurnRefusal, fingerprint: string): FireResult {
    const { since } = monthOfPerson(db, this.options.config(), owner, this.now());
    const notify = this.options.notify ?? notifyOperatorChannel;
    tellOwnersOnce(db, owner, refusal, since, (message, onResult) => notify(`⚠️ Calendar: ${message}`, onResult, "calendar"));
    // The run table has no skip reason for these two, so they are filed under the nearest; the row's words say the real one.
    return this.skip(owner, trigger, refusal.reason === "limit" ? "monthly_cost_cap" : "unpriced_model", fingerprint, whyRunSkipped(db, owner, refusal));
  }

  /** The operator hears once a day for each user of what holds their runs (FR-058). Told before the skip is recorded. */
  private tellDaily(owner: string, reason: SkipReason, timeZone: string, say: (whose: string) => string): void {
    const db = initDb();
    if (skippedSince(db, owner, reason, periodStarts(this.now(), timeZone).day)) return;
    const id = memberIdOf(owner);
    const whose = owner === OPERATOR_ASSIGNEE ? "your calendar" : `${(id && getUserById(db, id)?.displayName) || owner}'s calendar`;
    const notify = this.options.notify ?? notifyOperatorChannel;
    notify(`⚠️ Calendar: ${say(whose)}`, undefined, "calendar");
  }

  private tellOverCap(owner: string, cap: SkipReason, timeZone: string): void {
    const config = this.options.config();
    const limit = cap === "daily_cap"
      ? `its ${dailyLimit(config)} scheduler runs for today`
      : `the month's scheduler spend limit ($${monthlyLimit(config) ?? 0})`;
    this.tellDaily(owner, cap, timeZone, (whose) => `${whose} has reached ${limit}. Further runs are skipped until it resets.`);
  }

  /** The row that locks the calendar for this run, with its deadline running. */
  private open(owner: string, trigger: RunTrigger, runner: Runner, fingerprint: string): string {
    const db = initDb();
    const minutes = this.options.config().calendar?.runs?.deadlineMin ?? DEFAULT_DEADLINE_MIN;
    const runId = insertRun(db, {
      owner, trigger, status: "running", fingerprint, startedAt: this.at(),
      deadlineAt: new Date(this.now() + minutes * 60_000).toISOString(),
      employee: runner.employee?.name ?? null, engine: runner.engine, model: runner.model ?? null, effort: runner.effort ?? null,
    });
    startRunCauses(db, runId, owner);
    this.versions.set(runId, new Map(listBlocks(db, owner).map((block) => [block.id, block.version])));
    this.expireAfter(runId, minutes * 60_000);
    this.tell(owner);
    return runId;
  }

  private async begin(owner: string, trigger: RunTrigger, runner: Runner, check: ConfigCheck, fingerprint: string): Promise<FireResult> {
    const runId = this.open(owner, trigger, runner, fingerprint);
    try {
      const tie = (sessionId: string): void => updateRun(initDb(), runId, { sessionId });
      const outcome = await this.options.spawn(spawnInput({ runId, owner, trigger, rules: check.rules }, runner, tie));
      if (!outcome.ok) return this.refused(runId, outcome.error);
      const { session, dispatched } = outcome;
      updateRun(initDb(), runId, { engine: session.engine, model: session.model ?? runner.model ?? null });
      // How the operator finds a run to stop: its ids, and nothing of whose it is or what it holds.
      logger.info(`[calendar] run ${runId} is session ${session.id} (${session.employee ?? "no agent"}, ${session.engine})`);
      // Its owner's account went while the session was being started, when there was no session yet to stop.
      if (readRun(initDb(), runId)?.status === "interrupted") this.options.stopSession(session.id, GONE);
      if (!dispatched) this.close(runId, { status: "failed", failReason: "session_error" });
    } catch (error) {
      return this.refused(runId, message(error));
    }
    return { runId };
  }

  private refused(runId: string, error: string): FireResult {
    logger.warn(`[calendar] the session of run ${runId} was refused: ${error}`);
    this.close(runId, { status: "refused", summary: `The session was not started: ${error}` });
    return { runId };
  }

  /* ── Closing one ──────────────────────────────────────────────────────────── */

  private expireAfter(runId: string, ms: number): void {
    const timer = setTimeout(() => this.quietly("a run's deadline", () => this.expire(runId)), ms);
    timer.unref?.();
    this.deadlines.set(runId, timer);
  }

  private expire(runId: string): void {
    const run = readRun(initDb(), runId);
    if (run?.status !== "running") return;
    this.close(runId, { status: "failed", failReason: "deadline" });
    // Closed first, so the session's own end finds nothing left to close.
    if (run.sessionId) this.options.stopSession(run.sessionId, "The calendar run passed its deadline");
  }

  /** Close an open run, and start whatever waited for it. */
  private close(runId: string, patch: RunPatch & { status: CalendarRun["status"] }): void {
    const db = initDb();
    const run = readRun(db, runId);
    if (run?.status !== "running") return;
    updateRun(db, runId, { ...patch, endedAt: this.at() });
    if (patch.status !== "applied") returnRunCauses(db, runId);
    this.release(runId);
    for (const owner of requestedOwners(db)) {
      if (this.timers.has(owner) || runningRun(db, owner)) continue;
      this.arm(owner);
      // When its next run is has changed, and nothing on its own calendar says so.
      if (owner !== run.owner) this.tell(owner);
    }
    this.tell(run.owner);
  }

  private release(runId: string): void {
    clearTimeout(this.deadlines.get(runId));
    this.deadlines.delete(runId);
    this.versions.delete(runId);
  }

  /** A run's session came to rest: its cost is known now, and one that never submitted has failed. */
  private settled(session: Session): void {
    if (!isCalendarRunSession(session)) return;
    const db = initDb();
    for (const run of runsOfSession(db, session.id)) {
      updateRun(db, run.id, { costUsd: session.totalCost });
      const atRest = session.status !== "running" && session.status !== "waiting";
      if (atRest) this.close(run.id, { status: "failed", ...failureOf(session) });
      if (run.status !== "running") this.tell(run.owner);
    }
  }

  /** What a stopped run had spent is known only now. It is read from its session, so there is nothing to write. */
  private costed(sessionId: string): void {
    for (const run of runsOfSession(initDb(), sessionId)) this.tell(run.owner);
  }

  /* ── The run's own two tools ──────────────────────────────────────────────── */

  /** The open run of the calling session, else a `409 run_closed`. */
  private openRun(sessionId: string): CalendarRun {
    const run = runKeyedBy(sessionId);
    if (run?.status !== "running" || run.sessionId !== sessionId || !this.versions.has(run.id)) {
      throw new CalendarError(409, "run_closed", CLOSED);
    }
    if (Date.parse(run.deadlineAt!) <= this.now()) {
      this.expire(run.id);
      throw new CalendarError(409, "run_closed", CLOSED);
    }
    return run;
  }

  context(sessionId: string) {
    const run = this.openRun(sessionId);
    this.options.repair().flush(run.owner);
    return runContext({ db: initDb(), owner: run.owner, runId: run.id, sessionId, config: this.options.config(), now: this.now() });
  }

  /** The run's one change set: checked against the calendar as it now is, and applied together (FR-056). */
  submit(sessionId: string, body: SubmitBody) {
    const run = this.openRun(sessionId);
    const db = initDb();
    const config = this.options.config();
    // Turned off while the run was going: nothing on it is planned or moved. One whose plan was brought over to another calendar is
    // off too, and there each change is answered for itself below.
    if (!isPlaced(db, run.owner, config) && !movedAwaySince(db, run.owner, run.startedAt)) throw new CalendarError(409, "calendar_not_enabled", "The calendar has been turned off, so nothing was changed");
    const repair = this.options.repair();
    repair.flush(run.owner);
    const before = fingerprintOf(db, run.owner, config).fingerprint;
    const seen = this.versions.get(run.id)!;
    const reader = runReader(db, run.owner);
    const checked = checkChanges({
      snapshot: buildSnapshot(db, run.owner, config).snapshot,
      now: this.now(),
      changes: body.changes,
      unchanged: new Set(listBlocks(db, run.owner).filter((block) => seen.get(block.id) === block.version).map((block) => block.id)),
      readable: (todoId) => reader.canReadTodo(todoId),
    });
    const changes = applyRunChanges(db, run.owner, run.id, checked.accepted);
    // Kept and told without a repeat, or a day of one still to come, for an earlier end: a run's record names Todos only.
    const atRisk = runAtRisk(repair.settle(run.owner)?.result.atRisk ?? [], () => true);
    // Only when nothing else moved during the run is its own result what the next hour is compared with.
    const unchanged = before === run.fingerprint;
    this.close(run.id, {
      status: "applied", changes, rejected: checked.rejected, atRisk,
      summary: summaryOf(body),
      fingerprint: unchanged ? fingerprintOf(db, run.owner, config).fingerprint : run.fingerprint,
    });
    for (const change of changes) if (change.op === "estimate") this.options.announce(change.todoId);
    const told = new Set<string>();
    const reasonOf = earlierReasons(db, reader, { runId: run.id, sessionId }, told);
    // What a block said before is an earlier run's words; the run's record keeps them whole.
    const applied = changes.map((change) => (isBlockImage(change.before)
      ? { ...change, before: { ...change.before, ...reasonOf(change.before) } } : change));
    return {
      ...routeNotice(db, { boards: told }, sessionId),
      applied,
      rejected: checked.rejected,
      atRisk: runAtRisk(atRisk, (todoId) => reader.canReadTodo(todoId)),
    };
  }

  /** Only the last applied run of a calendar is taken back, and not under one that is planning on it (FR-057). */
  private refuseUndo(run: CalendarRun): void {
    const db = initDb();
    if (run.status !== "applied") throw new CalendarError(409, "calendar_run_not_undoable", "Only an applied run can be undone");
    if (lastAppliedRun(db, run.owner)?.id !== run.id) {
      throw new CalendarError(409, "calendar_run_not_latest", "Only the last applied run can be undone");
    }
    if (runningRun(db, run.owner)) throw new CalendarError(409, "calendar_run_in_progress", "A run is in progress");
    if (movedAwaySince(db, run.owner, run.startedAt)) throw new CalendarError(409, "calendar_run_not_undoable", MOVED_AWAY);
  }

  private placing(): Placing {
    return { config: this.options.config(), now: this.now() };
  }

  /** What `undo` would put back, and what it would leave, with nothing written. */
  previewUndo(run: CalendarRun): Undone {
    this.refuseUndo(run);
    this.options.repair().flush(run.owner);
    return previewUndo(initDb(), run, this.placing());
  }

  /** Take back the last applied run of its calendar (FR-057). */
  undo(run: CalendarRun, author: ChangeAuthor): Undone {
    this.refuseUndo(run);
    const db = initDb();
    const done = undoRun(db, run, author, this.placing());
    this.options.repair().settle(run.owner);
    // What was taken back is not a change to plan again for.
    updateRun(db, run.id, { status: "undone", fingerprint: fingerprintOf(db, run.owner, this.options.config()).fingerprint });
    for (const change of done.restored) if (change.op === "estimate") this.options.announce(change.todoId);
    this.tell(run.owner);
    return done;
  }
}

/**
 * Why a run whose session came to rest without a submit failed. A run whose tools never came says so in its summary; a board
 * member's is held, and its session is told only to try later, which is said for that reason alone.
 */
function failureOf(session: Session): { failReason: StoredFailReason; summary?: string } {
  if (session.status !== "error") return { failReason: "no_submit" };
  const toolsMissing = [TOOLS_NOT_ATTACHED, TRY_LATER].some((words) => session.lastError?.includes(words));
  return { failReason: "session_error", ...(toolsMissing ? { summary: TOOLS_NOT_ATTACHED } : {}) };
}

/** The run's words for its record, with what it decided against where that was a choice (FR-057). */
function summaryOf({ summary, decidedAgainst }: SubmitBody): string {
  if (decidedAgainst.length === 0) return summary;
  return `${summary}\n\nDecided against:\n${decidedAgainst.map((item) => `- ${item}`).join("\n")}`;
}

function describe(result: FireResult | undefined): string {
  if (!result) return "nothing";
  if ("runId" in result) return "a run started";
  return "followUp" in result ? "a run in progress" : `skipped (${result.skipped})`;
}

/** What a run held back by its engine's check says in its row: that it waits (for the check, or to read the engine's version again), that this version failed, or why the engine can never hold a chat (the words a Start gets). */
function heldBackWords(verdict: { waits: boolean; message: string }): string {
  if (verdict.waits && verdict.message === VERSION_UNREADABLE) return "the version of the engine it runs on could not be read, and the run is tried again by itself";
  if (verdict.waits) return "the engine it runs on is being checked, and the run starts by itself when that is done";
  return verdict.message === NOT_AVAILABLE ? "this version of the engine it runs on is not available" : verdict.message;
}
