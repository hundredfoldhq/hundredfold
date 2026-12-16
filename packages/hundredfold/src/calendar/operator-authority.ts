import type { Database as DatabaseType } from "better-sqlite3";
import { operatorMode } from "./operator-mode.js";
import { readOperatorChoice, setOperatorAccount, type OperatorEventKind } from "./operator-account.js";

/**
 * Who may choose, confirm, hand over or unset the operator's account (spec 013, call C79), as one table in code so that the
 * page, the command on the gateway's machine and the tests all ask the same question.
 *
 * While nothing is confirmed a signed-in owner may choose and confirm their own account only, or unset it (a decision to
 * share), and the gateway's own token may do anything. Once it is, only the chosen account (which may hand over or unset)
 * and the gateway's own token may change it; when the chosen account is no longer an active owner, the token alone chooses
 * again and personal things stay closed to everybody else until then. An agent session never does any of it: the route
 * refuses a session before it comes here.
 */

export type Chooser =
  /** The gateway's own token: a person on the gateway's machine. */
  | { kind: "token" }
  /** A browser signed in as this active owner account. */
  | { kind: "account"; userId: string }
  /** A paired browser or anything else with no account. */
  | { kind: "none" };

export interface ChoiceRequest {
  /** The account to be the operator's, or null to share everything again. */
  target: string | null;
  /** Confirm it: the list of what closes has been read. */
  confirm: boolean;
  /** For an unset of a confirmed choice: the page said everything personal is shared again. */
  share: boolean;
}

export interface ChoiceRefusal {
  status: 400 | 403 | 409;
  code: string;
  error: string;
}

const refuse = (status: ChoiceRefusal["status"], code: string, error: string): ChoiceRefusal => ({ status, code, error });

const unconfirmedRefusal = (who: Chooser, request: ChoiceRequest): ChoiceRefusal | undefined => {
  if (who.kind !== "account") return undefined;
  // A signed-in owner chooses and confirms their own account, or decides to share; never another's.
  return request.target === null || request.target === who.userId
    ? undefined
    : refuse(403, "operator_own_account_only", "You may choose only your own account as the operator's: the other account's owner confirms theirs");
};

/** Once confirmed: the chosen account alone, besides the token, and what it does needs its say-so. */
function confirmedRefusal(who: Chooser, request: ChoiceRequest, chosen: string | null): ChoiceRefusal | undefined {
  if (who.kind !== "account") return undefined;
  if (chosen === null) {
    return refuse(403, "operator_lapsed", "The operator's account is no longer an active owner. Choose again with `hundredfold operator-account` on the gateway's machine");
  }
  if (who.userId !== chosen) {
    return refuse(403, "operator_account_protected", "Only the operator's account, or `hundredfold operator-account` on the gateway's machine, changes who the operator is");
  }
  if (request.target === chosen) return undefined;
  if (request.target === null) {
    return request.share ? undefined : refuse(409, "operator_share_confirm", "This shares everything personal with every owner account again. Send share: true to do it");
  }
  return request.confirm ? undefined : refuse(409, "operator_handover_confirm", "Handing over closes everything personal to you and opens it to the other account. Send confirm: true to do it");
}

/**
 * Why this chooser may not make this change, or undefined. `authRequired` is whether sign-in is turned on: where it is
 * not, every browser that reaches the app is the operator, so nothing can be confirmed.
 */
export function choiceRefusal(db: DatabaseType, who: Chooser, request: ChoiceRequest, authRequired: boolean): ChoiceRefusal | undefined {
  if (who.kind === "none") {
    return refuse(403, "sign_in_required", "Sign in as an account to choose the operator's: a browser with no account has no say in it");
  }
  if (request.confirm && request.target === null) return refuse(400, "calendar_invalid", "There is nothing to confirm when nobody is chosen");
  if (request.confirm && !authRequired) {
    return refuse(409, "sign_in_off", "Sign-in is turned off, so everyone who reaches the app is the operator and nothing can be confirmed");
  }
  const mode = operatorMode(db);
  return mode.closed ? confirmedRefusal(who, request, mode.account) : unconfirmedRefusal(who, request);
}

export interface ChoiceMade {
  kind: OperatorEventKind;
}

/** What a choice is recorded as: an unset, a hand-over of a confirmed choice to another account, a confirmation, or a plain choice. */
function kindOf(db: DatabaseType, who: Chooser, request: ChoiceRequest, closed: boolean): OperatorEventKind {
  if (request.target === null) return "unset";
  const before = readOperatorChoice(db);
  const held = before.state === "chosen" || before.state === "lapsed" ? before.accountId : undefined;
  if (closed && held !== undefined && held !== request.target) return "handed_over";
  return request.confirm || (closed && who.kind === "token") ? "confirmed" : "chosen";
}

/** Makes the change `choiceRefusal` let through, recorded as who made it. */
export function makeChoice(db: DatabaseType, who: Chooser, request: ChoiceRequest, at = new Date().toISOString()): ChoiceMade {
  const by = who.kind === "account" ? `user:${who.userId}` : "gateway-token";
  const closed = operatorMode(db).closed;
  const kind = kindOf(db, who, request, closed);
  // The gateway's own token chooses with the list in front of it, so a choice it makes while things are closed stays confirmed.
  const confirm = request.target !== null && (request.confirm || (closed && who.kind === "token"));
  setOperatorAccount(db, request.target, by, at, { confirm, kind });
  return { kind };
}
