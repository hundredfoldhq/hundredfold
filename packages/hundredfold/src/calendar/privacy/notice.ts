import type { Database as DatabaseType } from "better-sqlite3";
import { wireHeader } from "../../shared/wire-names.js";
import { privateBoardsCarried, type CarriedContent } from "./detect.js";

/**
 * The private-board notice (FR-077): what a session is told whenever the gateway hands it private-board content, in its
 * instructions or in a tool result. What counts as private is the detector's to say (detect.ts).
 */

export const PRIVATE_NOTICE_KEY = "privateNotice";
/** Where an answer that is a list carries the notice, URI-encoded. */
export const PRIVATE_NOTICE_HEADER = wireHeader("private-notice");

/** The notice for this content, or undefined when it carries nothing private. */
export function privateNotice(db: DatabaseType, content: CarriedContent): string | undefined {
  const boards = privateBoardsCarried(db, content);
  if (boards.length === 0) return undefined;
  const named = boards.map((board) => `"${board}"`).join(", ");
  return `PRIVATE BOARD ${named}: this carries content from a private board, which only its members may read. `
    + "Do not write it into shared notes or memory, onto other boards, or into messages to anyone who is not a member.";
}

/** The notice as the opening paragraph of instructions, or nothing. */
export function privateNoticePrefix(db: DatabaseType, content: CarriedContent): string {
  const notice = privateNotice(db, content);
  return notice ? `${notice}\n\n` : "";
}
