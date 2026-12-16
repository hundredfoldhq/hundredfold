import type { Database as DatabaseType } from "better-sqlite3";
import { operatorMode } from "../operator-mode.js";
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
