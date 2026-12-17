import type { Database as DatabaseType } from "better-sqlite3";
import { personalEmployeeRowPerson } from "../../calendar/privacy/personal-employees.js";
import type { Session } from "../../shared/types.js";
import { isHeldSession } from "./held-sessions.js";
import { standingOf } from "./standing.js";

/**
 * A person's own employee may run for somebody who is not an owner only as a held session. A chat that has no hold row was
 * made while its person was an owner (an owner later made a member keeps their chats with their own employees, made unheld),
 * and it never runs outside the lock: whatever its person is now, and on whatever path its turn is reached. An owner's own
 * employees, company employees and chats with no employee are not judged here.
 *
 * The person is read from the employee's row alone, as the hold is (standing.ts): a file that was edited or moved does not
 * make the employee look ordinary. A person who cannot be looked up is not an owner, and the turn is refused.
 */
export function unheldTurnRefusal(db: DatabaseType, session: Pick<Session, "id" | "employee">): string | undefined {
  if (!session.employee || isHeldSession(session.id)) return undefined;
  const person = personalEmployeeRowPerson(db, session.employee);
  if (person === undefined) return undefined;
  return standingOf(db, person) === "owner" ? undefined : "this chat was not made held, and its person is not an owner: it takes no turn, and a new chat is held";
}
