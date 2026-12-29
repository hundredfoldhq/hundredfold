import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { chatTurnsWithoutCost, runsWithoutCost, spendOfPerson } from "../../calendar/runs/spend.js";
import { formatDay } from "../../calendar/time.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { notifyOperatorChannel } from "../operator-notification.js";
import { HOLD_CHECK_PERSON, type HeldToolset } from "./held-sessions.js";
import { monthOfPerson } from "./allowance-month.js";
import { mayChoose, readAllowance, type MemberAllowance } from "./member-allowance.js";

/**
 * The check made before every turn of a board member's employee, and before a scheduler run on a member's calendar starts (call C96).
 * One question, asked in both places, with one count behind it: `spendOfPerson`, the function that says what a person has cost.
 *
 * The month is `monthOfPerson`'s (allowance-month.ts).
 *
 * A turn that is already running when the limit is reached finishes. Two at once is the most a member has (turn-slots.ts), so the
 * limit can be passed by two turns and no more.
 */

export type TurnRefusal =
  | { ok: false; reason: "not-allowed" | "engine" | "model" | "no-model" | "limit" | "cost-unknown"; message: string; startsAgain: string };
export type TurnVerdict = { ok: true } | TurnRefusal;

export interface MemberTurn {
  /** `user:<id>`. */
  person: string;
  /** What the session is held to: a chat or Todo work (`held-chat`), or a scheduler run's own session (`calendar-run`). */
  toolset: HeldToolset;
  engine: string;
  /** The model the turn runs on, or undefined when nothing names one (a chat is then refused). */
  model?: string;
  /** A scheduler run that runs as one of the member's own employees is asked as a chat is: on, and an engine and model that were ticked. */
  withEmployee?: boolean;
}

const refuse = (reason: TurnRefusal["reason"], message: string, startsAgain: string): TurnRefusal => ({ ok: false, reason, message, startsAgain });

/** Whether the owners' ticked engines and models judge a turn: a chat or Todo work, and a scheduler run with an agent. */
export const judgedByTicks = (toolset: MemberTurn["toolset"], withEmployee: boolean): boolean => toolset === "held-chat" || withEmployee;

/**
 * Whether the member's next turn may start.
 *
 *  - A chat or Todo work, and a scheduler run that runs as one of their employees, need the member's employees to be on, and the engine and model to be ones the owners ticked. The model is
 *    the one the turn really runs on: a turn that names none is refused, since the engine's own default was never ticked.
 *  - Anything of theirs, a scheduler run too, is stopped by the limit once the month's cost has reached it: 0 stops at once.
 *  - A turn whose cost is not known is not free. While there is one in the month, nothing starts, since the figure cannot be trusted.
 *    An owner saving the allowance clears it (`costClearedAt`): what ran before the save counts at zero and holds nothing.
 *
 * A member whose employees were never allowed has the scheduler as it is without any of this: no limit of theirs, no say here. The
 * check's own chats belong to nobody and are not asked.
 */
export function checkMemberTurn(db: DatabaseType, config: HundredfoldConfig, turn: MemberTurn, now: number = Date.now()): TurnVerdict {
  if (turn.person === HOLD_CHECK_PERSON) return { ok: true };
  const allowance = readAllowance(db, turn.person);
  const { since, startsAgain } = monthOfPerson(db, config, turn.person, now);
  if (judgedByTicks(turn.toolset, turn.withEmployee === true)) {
    const notAllowed = chatRefusal(allowance, turn, startsAgain);
    if (notAllowed) return notAllowed;
  }
  return (allowance && spendRefusal(db, allowance, turn.person, since, startsAgain)) || { ok: true };
}

/** A chat or Todo work needs the member's employees on, and the engine and the model to be ones the owners ticked. */
function chatRefusal(allowance: MemberAllowance | undefined, turn: MemberTurn, startsAgain: string): TurnRefusal | undefined {
  if (!allowance?.on) return refuse("not-allowed", "Your assistants are not turned on. An owner can allow them.", startsAgain);
  if (turn.model === undefined) return refuse("no-model", "This assistant has no model set, so it cannot run. Pick one of the models your owners have allowed, in this assistant's settings.", startsAgain);
  if (!mayChoose(allowance, turn.engine, undefined)) return refuse("engine", "This assistant runs on an engine your owners have not allowed.", startsAgain);
  if (!mayChoose(allowance, turn.engine, turn.model)) return refuse("model", "This assistant runs on a model your owners have not allowed.", startsAgain);
  return undefined;
}

/** Where unknown costs are counted from: the month's start, or the owners' last save of the allowance when that is later. */
export function unknownSince(allowance: MemberAllowance | undefined, since: string): string {
  const cleared = allowance?.costClearedAt ? Date.parse(allowance.costClearedAt) : undefined;
  // A turn at the very moment of the save was before it: only what is after counts.
  return cleared !== undefined && cleared + 1 > Date.parse(since) ? new Date(cleared + 1).toISOString() : since;
}

/**
 * Turns since `from` whose cost is not known: a scheduler run with none; a chat turn that reached a model and reported tokens with
 * no figure for them; and a turn the engine itself said it could not cost, which leaves no tokens and is written down as it ends
 * (`recordUnknownTurn`). A turn that was refused or failed before any model ran is none of them.
 */
export function unknownTurnsOf(db: DatabaseType, person: string, from: string): number {
  const said = db.prepare("SELECT COUNT(*) FROM member_unknown_turns WHERE person = ? AND at_ms >= ?").pluck().get(person, Date.parse(from)) as number;
  return runsWithoutCost(db, person, from) + chatTurnsWithoutCost(db, person, from) + said;
}

/** Writes down that the turn that just ended, of this person's, has a cost nobody knows. */
export function recordUnknownTurn(db: DatabaseType, person: string, at: number = Date.now()): void {
  db.prepare("INSERT INTO member_unknown_turns (person, at_ms) VALUES (?, ?)").run(person, at);
}

/** The month's figure against the limit, then against a cost nobody knows. */
function spendRefusal(db: DatabaseType, allowance: MemberAllowance, person: string, since: string, startsAgain: string): TurnRefusal | undefined {
  const day = formatDay(startsAgain);
  if (spendOfPerson(db, person, since).costUsd >= allowance.limitUsd) {
    const message = allowance.limitUsd === 0
      ? "Your owners have not given your assistants anything to spend, so nothing of theirs starts. Only an owner can raise the limit."
      : `Your assistants have used this month's allowance, so nothing of theirs starts until ${day}. Only an owner can raise it.`;
    return refuse("limit", message, startsAgain);
  }
  const from = unknownSince(allowance, since);
  if (unknownTurnsOf(db, person, from) > 0) {
    return refuse("cost-unknown", `What a turn of your assistants cost this month is not known, so nothing of theirs starts until an owner saves your allowance, or until ${day}. The owners have been told.`, startsAgain);
  }
  return undefined;
}

/** What stops a member's next turn for money, in words for the owner reading that member's page in People: the refusal's own are the member's. */
export function holdForOwner(db: DatabaseType, person: string, refusal: TurnRefusal): string {
  const day = formatDay(refusal.startsAgain);
  if (refusal.reason === "limit") {
    return readAllowance(db, person)?.limitUsd === 0
      ? "Their limit is $0, so nothing of theirs starts. Raise it to let them start."
      : `They have used this month's allowance, so nothing of theirs starts until ${day}. Raise the limit to let them start sooner.`;
  }
  if (refusal.reason === "cost-unknown") return `What one of their turns cost this month is not known, so nothing of theirs starts until you save this, or until ${day}.`;
  return refusal.message;
}

/**
 * Why a scheduler run on a member's calendar did not start, in words for whoever reads the run: the real reason, whatever skip
 * reason the run is filed under (the run table has none for these). Anything but the two a run can be stopped for is the refusal's own.
 */
export function whyRunSkipped(db: DatabaseType, person: string, refusal: TurnRefusal): string {
  const allowance = readAllowance(db, person);
  const day = formatDay(refusal.startsAgain);
  const off = allowance && !allowance.on ? " Their agents are not on." : "";
  if (refusal.reason === "limit" && allowance) {
    return allowance.limitUsd === 0
      ? `This member's limit is $0, so none of their agents' work or scheduler runs start. An owner can raise it.${off}`
      : `This member's limit of $${allowance.limitUsd} a month has been reached, so no scheduler run starts until ${day}. An owner can raise it.${off}`;
  }
  if (refusal.reason === "cost-unknown") {
    return `A turn of this member's agents has no known cost this month, so no scheduler run starts until an owner saves their allowance, or until ${day}.${off}`;
  }
  return refusal.message;
}

/** What the owners are told about a refusal, with the member's name: what they decide on, and never what was said. */
export function ownersAreToldOf(db: DatabaseType, person: string, refusal: TurnRefusal): string {
  const id = memberIdOf(person);
  const name = (id && getUserById(db, id)?.displayName) || "A member";
  const day = formatDay(refusal.startsAgain);
  if (refusal.reason === "limit") {
    const limit = readAllowance(db, person)?.limitUsd ?? 0;
    return `${name}'s assistants and calendar runs have reached the limit of $${limit} for this month. Nothing of theirs starts until ${day}, unless an owner raises it.`;
  }
  if (refusal.reason === "cost-unknown") {
    return `A turn of ${name}'s assistants has no known cost this month (an engine reported none, or the model has no known price), so their limit cannot be counted. Nothing of theirs starts until ${day}, unless an owner clears it by saving their allowance.`;
  }
  if (refusal.reason === "no-model") return `${name}'s assistant has no model set, so it cannot run. They can pick one of the models you have allowed in its settings.`;
  return `${name}'s assistants cannot start: ${refusal.message}`;
}

/**
 * Tells the owners of a refusal once in a month for each kind, however many turns it stops. Said at the limit and for an unknown
 * cost, and for an assistant with no model: the ones the owners can do something about. A refusal for a person who was never allowed, or for an engine or model, is not
 * news to them: it is what the allowance says. The mark is taken back if the message did not reach anybody, so it is tried again.
 */
export function tellOwnersOnce(db: DatabaseType, person: string, refusal: TurnRefusal, since: string, notify: (message: string, onResult: (sent: boolean) => void) => void = notifyOperatorChannel): void {
  if (refusal.reason !== "limit" && refusal.reason !== "cost-unknown" && refusal.reason !== "no-model") return;
  const took = db.prepare("INSERT OR IGNORE INTO member_allowance_notices (person, kind, month, told_at) VALUES (?, ?, ?, ?)")
    .run(person, refusal.reason, since, new Date().toISOString()).changes > 0;
  if (!took) return;
  notify(ownersAreToldOf(db, person, refusal), (sent) => {
    if (!sent) db.prepare("DELETE FROM member_allowance_notices WHERE person = ? AND kind = ? AND month = ?").run(person, refusal.reason, since);
  });
}
