import type { Database as DatabaseType } from "better-sqlite3";
import { personChoiceProblem } from "../accounts/todo-person.js";
import { getUserById } from "../accounts/users.js";
import { accountStandsForOperator } from "../calendar/operator-mode.js";
import { OPERATOR_ASSIGNEE } from "./operator-assignee.js";
import { isMemberIdentity, memberIdOf } from "./member-identity.js";
import type { WorkItem } from "./store.js";
import { storedTodoPerson } from "./todo-people.js";

/**
 * Who a Todo's blocker comment must tag: the person the Todo waits on.
 *
 * It is the stored person responsible when that person is a board member who can
 * still be named for the Todo (active, with a grant on its board, see
 * `personChoiceProblem`). In every other case it is the operator: no person, a
 * disabled user, a revoked grant, the operator named outright, or an instance
 * owner. An owner stands in the operator's place, and their user id is one the
 * board's members are not shown, so a tag naming it would put that id in text
 * members read; `@operator` reaches them instead.
 *
 * A member's tag is their user id, `@usr_<12 hex>`. Users have no handle, and the
 * id fits the `@mention` grammar (`parseMentions`).
 */
export interface BlockerAddressee {
  /** The person as stored on the Todo: `@operator` or `user:<id>`. */
  person: typeof OPERATOR_ASSIGNEE | `user:${string}`;
  /** What the blocker comment must contain, as written: `@operator` or `@usr_<12 hex>`. */
  tag: string;
  /** How the addressee reads in a refusal: the operator, or the member's name and role. */
  label: string;
}

const HUMAN_TAG_SLUG = /^(operator|usr_[0-9a-f]{12})$/;

/** Whether a mention slug (lowercased, as `parseMentions` returns it) names a person rather than an employee. */
export function isHumanTag(slug: string): boolean {
  return HUMAN_TAG_SLUG.test(slug);
}

/** The tag a person is mentioned by: `@operator`, or the member's user id behind an `@`. */
export function humanTagOf(person: string): string {
  const id = memberIdOf(person);
  return id ? `@${id}` : "@operator";
}

const OPERATOR: BlockerAddressee = { person: OPERATOR_ASSIGNEE, tag: "@operator", label: "the operator" };

export function blockerAddressee(db: DatabaseType, item: Pick<WorkItem, "id" | "rootId" | "department">): BlockerAddressee {
  const stored = storedTodoPerson(db, item.id);
  if (!isMemberIdentity(stored) || personChoiceProblem(db, item, stored) !== undefined) return OPERATOR;
  const id = memberIdOf(stored)!;
  const user = getUserById(db, id);
  // The account that stands for the operator is the operator; another owner is a person, and is addressed as one.
  if (user?.instanceRole === "owner" && accountStandsForOperator(db, id)) return OPERATOR;
  const name = user?.displayName;
  return { person: stored as `user:${string}`, tag: humanTagOf(stored), label: `${name ?? "a board member"}, the person responsible` };
}
