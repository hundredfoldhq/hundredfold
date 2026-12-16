import type { Database as DatabaseType } from "better-sqlite3";
import { getUserById } from "../../accounts/users.js";
import { isActiveOwner, operatorMode } from "../operator-mode.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { personSlots } from "./readable.js";

/**
 * Who a web or tool request is, as far as personal things go (spec 013, call C79). A request is one of three:
 *
 *  - `gateway`: made with the gateway's own token, which is a person on the gateway's machine, and stands for the operator;
 *  - `account`: made in a browser signed in as an active owner account;
 *  - `none`: made by a browser paired with a code, one whose session names no account (or an account that is no active
 *    owner's, or cannot be read), or no credential at all. Until the operator's account is confirmed it stands for the
 *    operator, as it always did; once it is, it stands for nobody, and keeps the company.
 *
 * The split is made here, where a request is identified, and not in `personSlots`, whose `@operator` with no account is
 * also the gateway's own work (notices, warnings, Google, a messaging connector's chats), which never closes.
 */
export type RequestPerson =
  | { kind: "gateway" }
  | { kind: "account"; userId: string }
  | { kind: "none" };

export const GATEWAY_PERSON: RequestPerson = { kind: "gateway" };
export const NO_ACCOUNT_PERSON: RequestPerson = { kind: "none" };

/** What older callers pass: an account id, or undefined, which has always meant the operator. */
export type PersonInput = RequestPerson | string | undefined;

export function asPerson(input: PersonInput): RequestPerson {
  if (input === undefined) return GATEWAY_PERSON;
  return typeof input === "string" ? { kind: "account", userId: input } : input;
}

/** The account behind the request, if it has one. */
export const accountOfPerson = (input: PersonInput): string | undefined => {
  const person = asPerson(input);
  return person.kind === "account" ? person.userId : undefined;
};

/** Whether this request stands for nobody now: it has no account, and the operator's has been confirmed. */
export function standsForNobody(db: DatabaseType, input: PersonInput): boolean {
  return asPerson(input).kind === "none" && operatorMode(db).closed;
}

/** The person slots a request holds. A request with no account holds `@operator` until the operator is confirmed, then none. */
export function slotsOfPerson(db: DatabaseType, input: PersonInput): string[] {
  const person = asPerson(input);
  if (person.kind === "account") return personSlots(db, person.userId);
  if (person.kind === "gateway") return [OPERATOR_ASSIGNEE];
  return operatorMode(db).closed ? [] : [OPERATOR_ASSIGNEE];
}

/**
 * What a dispatch or a message set for later keeps of who set it, in the column it already has for the account behind
 * the request: that account's id, nothing for the gateway's own token, and this mark for a request with no account, so
 * that when it is due the three can be told apart (call C79).
 */
export const NO_ACCOUNT_MARK = "no-account";

/**
 * What to store for the person who set something for later: the request's own person decides, never a name a proxy
 * forwarded with it (that one is not an account, and read back it would be the gateway's own, which is the operator).
 * A request with no account stores the mark; an account, its id; the gateway's own token, what the route attributed it to.
 */
export function recordedPerson(person: RequestPerson, attributed: string | undefined): string | undefined {
  if (person.kind === "none") return NO_ACCOUNT_MARK;
  return person.kind === "account" ? person.userId : attributed;
}

/**
 * Who set something for later, as it stands now: the account while it is still an active owner, the gateway's own token
 * for no record, and nobody for a request with no account, for an account that has since been deleted, demoted or
 * disabled, and for a name that is not an account (a proxy's forwarded identity: it is nobody's to act for).
 */
export function personRecorded(db: DatabaseType, recorded: string | null | undefined): RequestPerson {
  if (!recorded) return GATEWAY_PERSON;
  if (recorded === NO_ACCOUNT_MARK) return NO_ACCOUNT_PERSON;
  if (getUserById(db, recorded)) return isActiveOwner(db, recorded) ? { kind: "account", userId: recorded } : NO_ACCOUNT_PERSON;
  return NO_ACCOUNT_PERSON;
}
