/** How a memory request is refused (contracts/memory-api.md, "Errors"). */
import type { NoMemory, SessionScope } from "./scope.js";
import { unbrokenName } from "./store-names.js";
import type { MemoryErrorCode, StoreId } from "./types.js";

export type RefusalCode = Exclude<MemoryErrorCode, "pinned"> | "identify_session" | "private_mark" | "not_allowed";

export interface About {
  /** Put it in Activity. Every 403 goes there; a 404 only when the entry is in a store the caller may not use. */
  record?: boolean;
  /** For a person: the store they named, or the entry's. */
  store?: StoreId | null;
  /** The store the request named, as it named it. */
  target?: string;
  entryId?: string;
  /**
   * The request named a store that the caller may not read or that is none, or an entry that is in no store or in such a
   * one. The line says which of those it was to nobody, so it holds neither the name nor the id.
   */
  unnamed?: true;
}

/** What a line says it was aimed at when it names no store. A store's name is never these words. */
export const ANOTHER_STORE = "another store";

export class Refused extends Error {
  constructor(readonly status: number, readonly code: RefusalCode, message: string, readonly about: About = {}) {
    super(message);
    this.name = "Refused";
  }
}

export const IDENTIFY_SESSION =
  "Memory needs to know which session is asking. Send x-hundredfold-caller-session: $HUNDREDFOLD_SESSION_ID and "
  + "x-hundredfold-session-capability: $HUNDREDFOLD_SESSION_CAPABILITY.";

export const NO_MEMORY: Record<NoMemory, string> = {
  dedicated: "Memory is not available to this session, because it works on a Todo of a dedicated department that is not its own.",
};

export const NOWHERE_TO_WRITE = "This session carries private content of more than one board, so it has nowhere to write.";

/** The write store's name as the session may be told it, `shown` deciding how a name is written. */
export function writeStoreName(scope: SessionScope, shown: (store: string) => string): string {
  if (scope.writeStore === null) return "no store";
  return scope.writeHidden ? "a private store" : shown(scope.writeStore);
}

/** A marked session asked for a memory write outside its private store (FR-015). The same words whatever it named. */
export const privateMark = (scope: SessionScope, about: About = {}): Refused => forbidden("private_mark",
  scope.writeStore === null
    ? NOWHERE_TO_WRITE
    : `This session carries private content, so it writes to ${writeStoreName(scope, unbrokenName)} and nowhere else.`,
  about);

export const forbidden = (code: RefusalCode, message: string, about: About = {}): Refused =>
  new Refused(403, code, message, { record: true, ...about });

export const notAllowed = (message: string, about: About = {}): Refused => forbidden("not_allowed", message, about);

/** One text for an entry that is not there and one the caller may not reach (FR-007). */
export const noSuchEntry = (about: About = {}): Refused => new Refused(404, "not_found", "No such memory entry.", about);

export const badRequest = (message: string): Refused => new Refused(400, "bad_request", message);
