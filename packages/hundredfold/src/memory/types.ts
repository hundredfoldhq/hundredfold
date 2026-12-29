/** A store id: `company`, or `board:<department slug>` (a personal store is its personal board's). */
export type StoreId = string;

export const COMPANY_STORE: StoreId = "company";

export const boardStore = (department: string): StoreId => `board:${department}`;

export type EntryKind = "fact" | "log";

export type WriterKind = "employee" | "session" | "person" | "import";

export type ArchivedReason = "faded" | "person" | "session" | "import";

/** Who does a write or a change, as the caller identified them. The service records it and never checks it. */
export interface Actor {
  kind: Exclude<WriterKind, "import">;
  /** The employee id or person slot. Null for a session with no employee. */
  id: string | null;
  sessionId?: string | null;
  /** The session's Todo at the time. */
  todoId?: string | null;
}

export interface MemoryEntry {
  id: string;
  store: StoreId;
  text: string;
  kind: EntryKind;
  writer: { kind: WriterKind; id: string | null };
  sessionId: string | null;
  todoId: string | null;
  deposited: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** Computed for now, 0 to 1. A recall answers the value from before it strengthened the entry. */
  strength: number;
  recallCount: number;
  /** When a session's recall last returned it. An edit or a restore is no use of it. */
  lastUsedAt: string | null;
  pinned: boolean;
  archivedAt: string | null;
  archivedReason: ArchivedReason | null;
  /** The store it was first written to. Null unless that store is one the caller passed (FR-028a). */
  movedFrom: StoreId | null;
  indexed: boolean;
}

export type MemoryErrorCode = "bad_request" | "too_long" | "not_found" | "store_not_available" | "store_closed" | "pinned" | "version_conflict"
  | "not_archived" | "namespace_in_use";

export class MemoryError extends Error {
  constructor(
    readonly code: MemoryErrorCode,
    message: string,
    /** The entry as it stands, on a `version_conflict`. */
    readonly current?: MemoryEntry,
  ) {
    super(message);
    this.name = "MemoryError";
  }
}

/** Refuse a kind there is none of, as a request may carry one. */
export function checkKind(kind: unknown): asserts kind is EntryKind {
  if (kind !== "fact" && kind !== "log") throw new MemoryError("bad_request", "kind must be fact or log");
}

export const MAX_TEXT_LENGTH = 4000;

/** Refuse text no entry may hold. */
export function checkText(text: unknown): asserts text is string {
  if (typeof text !== "string" || text.trim() === "" || text.includes("\0")) throw new MemoryError("bad_request", "text is required");
  // Counted in characters, not UTF-16 units.
  if (text.length > MAX_TEXT_LENGTH && [...text].length > MAX_TEXT_LENGTH) {
    throw new MemoryError("too_long", `text is over ${MAX_TEXT_LENGTH.toLocaleString("en-GB")} characters`);
  }
}
