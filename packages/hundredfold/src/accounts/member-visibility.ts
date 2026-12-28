import type { Database as DatabaseType } from "better-sqlite3";
import { personSlots, Visibility } from "../calendar/privacy/readable.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { getWorkItem } from "../work-items/store.js";
import { getGrant } from "./board-members.js";
import { todoAccess } from "./member-access.js";
import { getUserById } from "./users.js";

/** What the member may read is what their boards and their own roots give them; everything else is busy time. */
class MemberVisibility extends Visibility {
  constructor(private readonly registry: DatabaseType, private readonly userId: string) {
    super(registry, () => ({ kind: "person", slots: personSlots(registry, userId) }), (department) => !!getGrant(registry, userId, department));
  }

  /** Always narrowing: a member never reads every Todo, private boards or none. */
  override get active(): boolean {
    return true;
  }

  override canReadTodo(id: string): boolean {
    const item = getWorkItem(id);
    // A disabled account holds nothing, whatever still runs for it.
    return !!item && getUserById(this.registry, this.userId)?.status === "active"
      && todoAccess(this.registry, this.userId, item) !== undefined;
  }
}

/**
 * What a calendar's owner reads, asked by them or by a run acting for them. A board member reads by their grants and
 * their own roots; the operator, and an instance owner in the operator's place, by the private-board rules alone.
 */
export function ownerVisibility(db: DatabaseType, owner: string): Visibility {
  const userId = memberIdOf(owner);
  if (userId && getUserById(db, userId)?.instanceRole !== "owner") return new MemberVisibility(db, userId);
  return new Visibility(db, () => ({ kind: "person", slots: personSlots(db, userId) }));
}
