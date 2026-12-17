import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { chatTurnsWithoutCost, spendOfPerson } from "../../calendar/runs/spend.js";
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
  | { ok: false; reason: "not-allowed" | "engine" | "model" | "limit" | "cost-unknown"; message: string; startsAgain: string };
export type TurnVerdict = { ok: true } | TurnRefusal;

export interface MemberTurn {
  /** `user:<id>`. */
  person: string;
  /** What the session is held to: a chat or Todo work (`held-chat`), or a scheduler run's own session (`calendar-run`). */
  toolset: HeldToolset;
  engine: string;
  /** The model the turn names, or undefined for the engine's own. */
  model?: string;
}

const refuse = (reason: TurnRefusal["reason"], message: string, startsAgain: string): TurnRefusal => ({ ok: false, reason, message, startsAgain });

/**
 * Whether the member's next turn may start.
 *
 *  - A chat or Todo work needs the member's employees to be on, and the engine and model to be ones the owners ticked.
 *  - Anything of theirs, a scheduler run too, is stopped by the limit once the month's cost has reached it: 0 stops at once.
 *  - A turn whose cost is not known is not free. While there is one in the month, nothing starts, since the figure cannot be trusted.
 *
 * A member whose employees were never allowed has the scheduler as it is without any of this: no limit of theirs, no say here. The
 * check's own chats belong to nobody and are not asked.
 */
export function checkMemberTurn(db: DatabaseType, config: HundredfoldConfig, turn: MemberTurn, now: number = Date.now()): TurnVerdict {
  if (turn.person === HOLD_CHECK_PERSON) return { ok: true };
  const allowance = readAllowance(db, turn.person);
  const { since, startsAgain } = monthOfPerson(db, config, turn.person, now);
  if (turn.toolset === "held-chat") {
    const notAllowed = chatRefusal(allowance, turn, startsAgain);
    if (notAllowed) return notAllowed;
  }
  return (allowance && spendRefusal(db, allowance, turn.person, since, startsAgain)) || { ok: true };
}

/** A chat or Todo work needs the member's employees on, and the engine and the model to be ones the owners ticked. */
function chatRefusal(allowance: MemberAllowance | undefined, turn: MemberTurn, startsAgain: string): TurnRefusal | undefined {
  if (!allowance?.on) return refuse("not-allowed", "Your assistants are not turned on. An owner can allow them.", startsAgain);
  if (!mayChoose(allowance, turn.engine, undefined)) return refuse("engine", "This assistant runs on an engine your owners have not allowed.", startsAgain);
  if (!mayChoose(allowance, turn.engine, turn.model)) return refuse("model", "This assistant runs on a model your owners have not allowed.", startsAgain);
  return undefined;
}

/** The month's figure against the limit, then against a cost nobody knows. */
function spendRefusal(db: DatabaseType, allowance: MemberAllowance, person: string, since: string, startsAgain: string): TurnRefusal | undefined {
  const day = formatDay(startsAgain);
  const spend = spendOfPerson(db, person, since);
  if (spend.costUsd >= allowance.limitUsd) {
    return refuse("limit", `Your assistants have used this month's allowance, so nothing of theirs starts until ${day}. Only an owner can raise it.`, startsAgain);
  }
  if (spend.costUnknownRuns + chatTurnsWithoutCost(db, person, since) > 0) {
    return refuse("cost-unknown", `What a turn of your assistants cost this month is not known, so nothing of theirs starts until ${day}. The owners have been told.`, startsAgain);
  }
  return undefined;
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
    return `A turn of ${name}'s assistants has no known cost this month (an engine reported none, or the model has no known price), so their limit cannot be counted. Nothing of theirs starts until ${day}.`;
  }
  return `${name}'s assistants cannot start: ${refusal.message}`;
}

/**
 * Tells the owners of a refusal once in a month for each kind, however many turns it stops. Said at the limit and for an unknown
 * cost: the two the owners can do something about. A refusal for a person who was never allowed, or for an engine or model, is not
 * news to them: it is what the allowance says. The mark is taken back if the message did not reach anybody, so it is tried again.
 */
export function tellOwnersOnce(db: DatabaseType, person: string, refusal: TurnRefusal, since: string, notify: (message: string, onResult: (sent: boolean) => void) => void = notifyOperatorChannel): void {
  if (refusal.reason !== "limit" && refusal.reason !== "cost-unknown") return;
  const took = db.prepare("INSERT OR IGNORE INTO member_allowance_notices (person, kind, month, told_at) VALUES (?, ?, ?, ?)")
    .run(person, refusal.reason, since, new Date().toISOString()).changes > 0;
  if (!took) return;
  notify(ownersAreToldOf(db, person, refusal), (sent) => {
    if (!sent) db.prepare("DELETE FROM member_allowance_notices WHERE person = ? AND kind = ? AND month = ?").run(person, refusal.reason, since);
  });
}
