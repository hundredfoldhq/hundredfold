import { claudeAuthScope, reportClaudeAuthOk } from "../sessions/claude-auth-watch.js";
import { dropLoginStops } from "../sessions/login-stops.js";
import { watchLogin, type LoginAnswer, type LoginWatch } from "../sessions/turn/login-verdict.js";
import { noteClaudeAuthOk } from "../shared/claude-auth-outage.js";
import { clearSignedOutHealth } from "../shared/engine-health.js";
import { claudeOutageScope, loginOutageScope, type EngineLogin } from "../shared/engine-logins.js";
import { rosterClaudeAccounts } from "../shared/engine-limits-accounts.js";
import { logger } from "../shared/logger.js";
import type { ApiContext } from "./api.js";
import { engineLimitsFeed } from "./engine-limits-feed.js";
import {
  owedAgain, owedSessions, restartOwedSession, whyNotRestarted, type OwedSession, type StoppedSession,
} from "./login-retry-sessions.js";
import { orgRegistry } from "./org-registry.js";

/**
 * "I've logged in, try again": read one login again and, if it is signed in, restart what its sign-out stopped.
 *
 * Credentials on disk do not prove the provider accepts them, and some logins cannot be read at all, so
 * one session goes first. The rest follow only once the provider has answered it, spaced out so that a login shared by many
 * sessions is not met by all of them at once. The moment one is refused, or cannot reach the provider, the rest stay
 * listed for the next press, and so does any session whose turn failed before it was answered.
 *
 * Nothing here renews a login or reads a secret. One run per login at a time, held in memory: a press during a run joins it,
 * and a gateway restart ends it with everything not yet restarted still on record.
 */

export type LoginRetryOutcome =
  /** Every session that could be restarted was. */
  | "restarted"
  /** The credentials themselves say signed out: nothing was tried. */
  | "signed-out"
  /** The provider refused a restarted session: the rest were held back. */
  | "refused"
  /** The host or the provider could not be reached: the rest were held back. */
  | "unreachable"
  /** No restarted session has shown the login to work: the rest were held back. */
  | "unproven"
  /** Signed in as far as can be read, and nothing was waiting. */
  | "signed-in"
  /** Nothing was waiting, and this login cannot be read. */
  | "unreadable"
  /** The run itself broke; what was not restarted is still listed. */
  | "failed";

export interface LoginRetry {
  phase: "reading" | "proving" | "restarting" | "done";
  startedAt: string;
  finishedAt?: string;
  outcome?: LoginRetryOutcome;
  /** The session that went first, or the one that ended the run. */
  proof?: StoppedSession;
  restarted: StoppedSession[];
  skipped: Array<StoppedSession & { reason: string }>;
}

export interface LoginRetryTiming {
  /** Between two restarts. */
  staggerMs: number;
  /** How long the first session has to get an answer: a sleeping remote host is woken for it. */
  proofMs: number;
  pollMs: number;
}

/** Sessions tried before the run gives up on getting an answer: one that fails for a reason of its own must not hold up the rest, and a fault they all share must not be met by all of them. */
const MAX_PROOFS = 3;

const TIMING: LoginRetryTiming = { staggerMs: 5_000, proofMs: 10 * 60_000, pollMs: 250 };
/** A finished run stays on its row this long. */
const REPORT_KEPT_MS = 60 * 60_000;

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

/** A session this run restarted. */
interface Restarted { ref: StoppedSession; rows: string[]; watch: LoginWatch }
/** One run's work: the login, the outage it is held under, who waits for it, and what was restarted so far. */
interface RetryWork { login: LoginRef; scope: string | undefined; due: OwedSession[]; tried: Restarted[] }

/** A login as the Logins list names it. */
export interface LoginRef { key: string; engine: string; host: string }

/** The scope this login's outage is kept under. A login no longer on the roster is found through a session that runs on it. */
function outageScope(login: LoginRef, owed: readonly OwedSession[], context: ApiContext): string | undefined {
  if (login.engine !== "claude") return loginOutageScope(login.key);
  const config = context.getConfig();
  const account = rosterClaudeAccounts(config).find((info) => info.key === login.key);
  if (account) return claudeOutageScope(account);
  const session = owed[0]?.session;
  return session && claudeAuthScope(session.employee ? orgRegistry(config).get(session.employee) : undefined, session);
}

export class LoginRetries {
  private readonly runs = new Map<string, LoginRetry>();

  constructor(private readonly timing: LoginRetryTiming = TIMING, private readonly feed: Pick<typeof engineLimitsFeed, "recheckLogin"> = engineLimitsFeed) {}

  /** The run under way for a login, or its last one while that is still news. */
  report(key: string, now: number = Date.now()): LoginRetry | undefined {
    const run = this.runs.get(key);
    if (run?.finishedAt && now - Date.parse(run.finishedAt) > REPORT_KEPT_MS) this.runs.delete(key);
    return this.runs.get(key);
  }

  /** The logins with a run to report. */
  reported(): string[] {
    return [...this.runs.keys()].filter((key) => this.report(key) !== undefined);
  }

  /** Start a run for the login, or join the one under way. Answers at once; the run reports through {@link report}. */
  start(login: LoginRef, context: ApiContext): LoginRetry {
    const current = this.runs.get(login.key);
    if (current && current.phase !== "done") return current;
    const run: LoginRetry = { phase: "reading", startedAt: new Date().toISOString(), restarted: [], skipped: [] };
    this.runs.set(login.key, run);
    void this.run(run, login, context).catch((err): LoginRetryOutcome => {
      logger.error(`Retry after signing in to ${login.key} broke: ${err instanceof Error ? err.message : String(err)}`);
      return "failed";
    }).then((outcome) => {
      Object.assign(run, { phase: "done", finishedAt: new Date().toISOString(), outcome });
      logger.info(`Retry after signing in to ${login.key}: ${outcome}, ${run.restarted.length} restarted, ${run.skipped.length} skipped`);
    });
    return run;
  }

  private async run(run: LoginRetry, login: LoginRef, context: ApiContext): Promise<LoginRetryOutcome> {
    const state = credentialState(await this.read(login, context));
    if (state === "signed-out") return "signed-out";
    const owed = owedSessions().filter((entry) => entry.loginKey === login.key);
    const scope = outageScope(login, owed, context);
    clearSignedOutHealth(login.engine === "claude" ? login.key : login.key.split("@")[0]!, login.host);
    const due = this.restartable(run, owed, context);
    if (due.length === 0) {
      if (state === "unreadable") return "unreadable";
      if (scope !== undefined) noteClaudeAuthOk(scope);
      await this.read(login, context);
      return "signed-in";
    }
    const work: RetryWork = { login, scope, due, tried: [] };
    try {
      return await this.restartAll(run, work, context);
    } finally {
      for (const { watch } of work.tried) watch.stop();
    }
  }

  private read(login: LoginRef, context: ApiContext): Promise<EngineLogin | undefined> {
    const config = context.getConfig();
    return this.feed.recheckLogin(config, login, { employees: orgRegistry(config).values() });
  }

  /** The sessions to restart. One that should not be is reported, and forgotten unless the next press may restart it. */
  private restartable(run: LoginRetry, owed: readonly OwedSession[], context: ApiContext): OwedSession[] {
    const all = owedSessions();
    return owed.filter((entry) => {
      const not = whyNotRestarted(entry, all, context);
      if (!not) return true;
      run.skipped.push({ ...entry.ref, reason: not.reason });
      if (!not.keep) dropLoginStops(entry.ref.id);
      return false;
    });
  }

  private async restartAll(run: LoginRetry, work: RetryWork, context: ApiContext): Promise<LoginRetryOutcome> {
    const { login, scope } = work;
    const rest = await this.prove(run, work, context);
    if (typeof rest === "string") return rest;
    if (scope !== undefined) {
      if (login.engine === "claude") reportClaudeAuthOk(scope);
      else noteClaudeAuthOk(scope);
    }
    // The reading the page holds was taken while the outage stood.
    const reread = this.read(login, context);
    run.phase = "restarting";
    for (const { ref } of rest) {
      await pause(this.timing.staggerMs);
      const ended = this.review(run, work);
      if (ended) return ended;
      this.restartOne(run, work, ref.id, context);
    }
    await reread;
    return "restarted";
  }

  /**
   * Restart sessions one at a time until one shows the login to work, and return those still to go. One that
   * fails for a reason of its own says nothing about the login, so the next is asked.
   */
  private async prove(run: LoginRetry, work: RetryWork, context: ApiContext): Promise<OwedSession[] | LoginRetryOutcome> {
    run.phase = "proving";
    for (const [index, { ref }] of work.due.entries()) {
      if (work.tried.length >= MAX_PROOFS) break;
      run.proof = ref;
      const restarted = this.restartOne(run, work, ref.id, context);
      if (!restarted) continue;
      const answer = await this.answer(restarted, context);
      if (!answer) return "unproven";
      const ended = this.review(run, work);
      if (ended) return ended;
      if (answer.verdict === "accepted" && answer.loginKey === work.login.key) return work.due.slice(index + 1);
    }
    return "unproven";
  }

  /** What the restarted turn shows of the login it runs under, undefined when the wait is over and it has shown nothing. */
  private async answer({ rows, watch }: Restarted, context: ApiContext): Promise<LoginAnswer | undefined> {
    const queue = context.sessionManager.getQueue();
    const deadline = Date.now() + this.timing.proofMs;
    for (;;) {
      // The queue can also let go of the turn without running it.
      const ended = !rows.some((id) => queue.hasInFlightItem(id));
      if (watch.answer) return watch.answer;
      if (ended) return { verdict: "unproven", loginKey: "" };
      if (Date.now() >= deadline) return undefined;
      await pause(this.timing.pollMs);
    }
  }

  /**
   * Look at every session restarted so far. One that is owed its turn again did not count: it is taken off the report's
   * restarted, with the reason. Answers how the run ends when this login was refused or could not be reached by one of them.
   */
  private review(run: LoginRetry, { login, tried }: RetryWork): "refused" | "unreachable" | undefined {
    const unanswered = tried.filter(({ ref, watch }) => watch.answer?.verdict !== "accepted" && run.restarted.includes(ref));
    for (const { ref, watch } of unanswered) {
      const ended = watch.answer && endsRun(watch.answer, login);
      if (!ended && !owedAgain(ref.id)) continue;
      run.restarted = run.restarted.filter((session) => session !== ref);
      if (!ended) run.skipped.push({ ...ref, reason: notAnswered(watch.answer, login) });
      else {
        run.proof = ref;
        return ended;
      }
    }
    return undefined;
  }

  /** Restart one session, read again first: it can have moved on while others went. */
  private restartOne(run: LoginRetry, work: RetryWork, sessionId: string, context: ApiContext): Restarted | undefined {
    const owed = owedSessions().find((entry) => entry.ref.id === sessionId);
    const [due] = owed ? this.restartable(run, [owed], context) : [];
    if (!due) return undefined;
    const watch = watchLogin(sessionId);
    const restarted = { ref: due.ref, watch, rows: restartOwedSession(due, context) };
    if (restarted.rows.length === 0) {
      watch.stop();
      run.skipped.push({ ...due.ref, reason: "what it was asked no longer needs an answer" });
      return undefined;
    }
    work.tried.push(restarted);
    run.restarted.push(due.ref);
    return restarted;
  }
}

/** How an answer ends the run: this login was refused, or it or its host could not be reached. Another login's answer does not. */
function endsRun({ verdict, loginKey }: LoginAnswer, login: LoginRef): "refused" | "unreachable" | undefined {
  return loginKey === login.key && (verdict === "refused" || verdict === "unreachable") ? verdict : undefined;
}

/** Why a restarted session is waiting again, when it says nothing of the login being retried. */
function notAnswered(answer: LoginAnswer | undefined, login: LoginRef): string {
  if (answer?.verdict === "refused" && answer.loginKey !== login.key) return "it went back to another login, which refused it";
  return "it failed again before it got an answer, so it is still waiting; open it to see why";
}

/** What the login's own credentials say, whatever a refused request has recorded against it. */
function credentialState(row: EngineLogin | undefined): "signed-in" | "signed-out" | "unreadable" {
  const state = row?.stored ?? row?.state;
  if (state === "expired") return "signed-out";
  return state === undefined || state === "unknown" || state === "refused" ? "unreadable" : "signed-in";
}

export const loginRetries = new LoginRetries();
