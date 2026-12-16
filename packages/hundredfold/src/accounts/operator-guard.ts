import type { Database as DatabaseType } from "better-sqlite3";
import { operatorDecisionPending, operatorMode } from "../calendar/operator-mode.js";
import type { RequestPerson } from "../calendar/privacy/request-person.js";

/**
 * What nobody but the operator may do to the operator's account (spec 013, call C79). Once the operator is confirmed, no
 * other owner can take the place by choosing, demoting, disabling, deleting or making a reset link, and a second owner is
 * not made until the first has decided. Each refusal answers with a code, so the page can say what to do instead.
 */

export interface GuardRefusal {
  status: 403 | 409;
  code: string;
  error: string;
}

export type AccountChange = "demote" | "promote" | "disable" | "enable" | "delete" | "reset-link";

const WORDS: Record<AccountChange, string> = {
  demote: "demote", promote: "promote", disable: "disable", enable: "switch on", delete: "delete", "reset-link": "make a reset link for",
};

/**
 * Why this request may not change that account, or undefined. The chosen account is changed by the gateway's own token
 * (`hundredfold operator-account`), and the account itself may make its own reset link; the rest only after it has handed
 * over or unset. A choice that lapsed is protected just the same: its account is still the operator's, and switching it
 * back on or making it a link to sign in would otherwise hand the place to whoever did it.
 */
export function protectedAccountRefusal(db: DatabaseType, actor: RequestPerson, targetId: string, change: AccountChange): GuardRefusal | undefined {
  const mode = operatorMode(db);
  if (!mode.closed || mode.chosen !== targetId) return undefined;
  if (actor.kind === "gateway") return undefined;
  if (actor.kind === "account" && actor.userId === targetId && change === "reset-link") return undefined;
  return {
    status: 403,
    code: "operator_account_protected",
    error: `This is the operator's account: only it, after handing over or unsetting, or a person on the gateway's machine with `
      + `\`hundredfold operator-account\`, may ${WORDS[change]} it`,
  };
}

/** Why a second owner account cannot be invited, promoted, re-enabled, set up or have an invite accepted yet, or undefined. */
export function secondOwnerRefusal(db: DatabaseType): GuardRefusal | undefined {
  if (!operatorDecisionPending(db)) return undefined;
  return {
    status: 409,
    code: "operator_unconfirmed",
    error: "Confirm which account is the operator's in Settings → Calendar first, or choose to share everything: "
      + "another owner would otherwise read everything personal on the first day",
  };
}
