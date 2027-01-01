import type { Database as DatabaseType } from "better-sqlite3";
import { isoNow } from "./ids.js";

export type BoardRole = "viewer" | "collaborator" | "owner";
export const BOARD_ROLES: readonly BoardRole[] = ["viewer", "collaborator", "owner"];

export function isBoardRole(value: unknown): value is BoardRole {
  return typeof value === "string" && (BOARD_ROLES as readonly string[]).includes(value);
}

export interface BoardGrant {
  userId: string;
  department: string;
  role: BoardRole;
  grantedBy: string;
  grantedAt: string;
}

interface GrantRow { user_id: string; department: string; role: BoardRole; granted_by: string; granted_at: string }

const toGrant = (row: GrantRow): BoardGrant => ({
  userId: row.user_id, department: row.department, role: row.role, grantedBy: row.granted_by, grantedAt: row.granted_at,
});

export function listGrantsForUser(db: DatabaseType, userId: string): BoardGrant[] {
  return (db.prepare("SELECT user_id, department, role, granted_by, granted_at FROM board_members WHERE user_id = ? ORDER BY department")
    .all(userId) as GrantRow[]).map(toGrant);
}

export function listGrantsForBoard(db: DatabaseType, department: string): BoardGrant[] {
  return (db.prepare("SELECT user_id, department, role, granted_by, granted_at FROM board_members WHERE department = ? ORDER BY granted_at, user_id")
    .all(department) as GrantRow[]).map(toGrant);
}

export function getGrant(db: DatabaseType, userId: string, department: string): BoardGrant | undefined {
  const row = db.prepare("SELECT user_id, department, role, granted_by, granted_at FROM board_members WHERE user_id = ? AND department = ?")
    .get(userId, department) as GrantRow | undefined;
  return row ? toGrant(row) : undefined;
}

type GrantListener = (userId: string) => void;

const grantListeners = new Set<GrantListener>();

/** Called after a person's grant is written or removed, so their open pages can be told to read again. */
export function onBoardGrantChanged(listener: GrantListener): () => void {
  grantListeners.add(listener);
  return () => { grantListeners.delete(listener); };
}

function notifyGrantChanged(userId: string): void {
  for (const listener of grantListeners) {
    try { listener(userId); } catch { /* a listener must not undo the change */ }
  }
}

/** Run before a write that can change who is on a board; what it returns is run once the write is done. */
type AccessWatch = (db: DatabaseType) => () => void;

const accessWatches = new Set<AccessWatch>();

/** Watch every write of a grant, an account or who the operator is, so that what the write changed can be told from before and after it. */
export function watchAccessWrites(watch: AccessWatch): () => void {
  accessWatches.add(watch);
  return () => { accessWatches.delete(watch); };
}

/** A watcher that fails must not stop the change, or undo it. */
function unfailing<T>(run: () => T): T | undefined {
  try { return run(); } catch { return undefined; }
}

/** Make a write of a grant, an account or who the operator is where the watchers see it. */
export function accessWrite<T>(db: DatabaseType, write: () => T): T {
  const after = [...accessWatches].map((watch) => unfailing(() => watch(db)));
  const result = write();
  for (const done of after) unfailing(() => done?.());
  return result;
}

/** Write the grant and tell nobody: for a caller whose own `accessWrite` it is part of. Any other uses {@link upsertGrant}. */
export function writeGrant(db: DatabaseType, grant: { userId: string; department: string; role: BoardRole; grantedBy: string; now?: number }): void {
  db.prepare(`INSERT INTO board_members (user_id, department, role, granted_by, granted_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, department) DO UPDATE SET role = excluded.role, granted_by = excluded.granted_by, granted_at = excluded.granted_at`)
    .run(grant.userId, grant.department, grant.role, grant.grantedBy, isoNow(grant.now ?? Date.now()));
}

/** Add the grant, or change its role when the person is already on the board. */
export function upsertGrant(db: DatabaseType, grant: { userId: string; department: string; role: BoardRole; grantedBy: string; now?: number }): BoardGrant {
  accessWrite(db, () => writeGrant(db, grant));
  notifyGrantChanged(grant.userId);
  return getGrant(db, grant.userId, grant.department)!;
}

export function removeGrant(db: DatabaseType, userId: string, department: string): boolean {
  const removed = accessWrite(db, () => db.prepare("DELETE FROM board_members WHERE user_id = ? AND department = ?").run(userId, department).changes > 0);
  if (removed) notifyGrantChanged(userId);
  return removed;
}
