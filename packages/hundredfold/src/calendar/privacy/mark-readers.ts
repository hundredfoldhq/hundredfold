import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { personSlots, privateBoards, Visibility, type Reader } from "./readable.js";

/**
 * Where a marked session may write (FR-078): only where everyone who can read is also on every private board the
 * session carries. Membership is `Visibility`'s answer, here as everywhere.
 */

export class MarkedSession {
  constructor(
    private readonly db: DatabaseType,
    readonly sessionId: string,
    /** The private boards the session carries; never empty. */
    readonly marks: readonly string[],
    private readonly employees: () => Iterable<string>,
  ) {}

  /** Whether this reader is on every board the session carries. */
  isMember(reader: Reader): boolean {
    const visibility = new Visibility(this.db, reader);
    return this.marks.every((board) => visibility.canReadBoard(board));
  }

  /**
   * Whether an employee's session is: the employee themself, or acting for the person this session acts for, which a
   * session it spawns or delegates inherits.
   */
  mayHandTo(employee: string | null): boolean {
    return this.isMember({ kind: "session", sessionId: this.sessionId, employee });
  }

  private everyone(): Reader[] {
    const users = this.db.prepare("SELECT id FROM users WHERE status = 'active'").pluck().all() as string[];
    return [
      { kind: "person", slots: [OPERATOR_ASSIGNEE] },
      ...users.map((id): Reader => ({ kind: "person", slots: personSlots(this.db, id) })),
      ...[...this.employees()].map((employee): Reader => ({ kind: "session", sessionId: "", employee })),
    ];
  }

  /** Whether something written on this board stays among the members. The company board and open boards do not. */
  mayWrite(board: string | null | undefined): boolean {
    if (!board || !privateBoards(this.db).has(board)) return false;
    if (this.marks.every((mark) => mark === board)) return true;
    return this.everyone()
      .filter((reader) => new Visibility(this.db, reader).canReadBoard(board))
      .every((reader) => this.isMember(reader));
  }
}
