/** What one memory request may do: which stores it reads and changes, as whom, and where its refusal is filed. */
import type { Database } from "better-sqlite3";
import { accountStandsForOperator, operatorMode } from "../calendar/operator-mode.js";
import type { Session } from "../shared/types.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { personStoreRole, personStores, type MemoryCaller } from "./access.js";
import { sessionScope, type SessionScope } from "./scope.js";
import type { Actor, StoreId } from "./types.js";

export interface RequestAccess {
  by: Actor;
  /** The stores it may read an entry of by its id. */
  read: StoreId[];
  /** The stores it may change an entry of. */
  change: StoreId[];
  /** The stores it may pin and unpin in. A pin puts an entry into the instructions of every session that recalls the store. */
  pin: StoreId[];
  /** A session's memory rules; null for a person, and for a held session, which has none. */
  scope: SessionScope | null;
  /** Whose readers see a refusal. `concerned` is the store a person named or the entry's. */
  filedUnder(concerned: StoreId | null): StoreId | null;
}

function sessionAccess(db: Database, session: Session): RequestAccess {
  const scope = sessionScope(db, session);
  const by: Actor = {
    kind: session.employee ? "employee" : "session", id: session.employee ?? null, sessionId: session.id, todoId: session.workItemId ?? null,
  };
  // By id it reaches what it recalls by default, and changes its write store's and the company's; a marked session, its
  // write store's alone (FR-033, FR-015).
  const read = scope?.recall ?? [];
  const change = scope?.marked ? read.filter((store) => store === scope.writeStore) : read;
  // It pins in the store it writes to, and only while unmarked. A private store is never one: unmarked, it cannot read it.
  const pin = scope?.marked ? [] : change.filter((store) => store === scope?.writeStore);
  return { by, read, change, pin, scope, filedUnder: () => scope?.refusalStore ?? null };
}

/** The slot a person writes as. A device with no account is the operator until the operator's account is confirmed. */
function personSlot(db: Database, userId: string | undefined): string | null {
  if (userId !== undefined) return accountStandsForOperator(db, userId) ? OPERATOR_ASSIGNEE : memberIdentity(userId);
  return operatorMode(db).closed ? null : OPERATOR_ASSIGNEE;
}

function userAccess(db: Database, userId: string | undefined): RequestAccess {
  const read = personStores(db, userId);
  const change = read.filter((store) => personStoreRole(db, userId, store) !== "viewer");
  return {
    by: { kind: "person", id: personSlot(db, userId) },
    read,
    change,
    pin: change,
    scope: null,
    filedUnder: (concerned) => concerned,
  };
}

export function requestAccess(db: Database, caller: MemoryCaller): RequestAccess {
  return caller.kind === "session" ? sessionAccess(db, caller.session) : userAccess(db, caller.userId);
}
