import type { Database as DatabaseType } from "better-sqlite3";
import { wireHeader } from "../../shared/wire-names.js";
import { privateBoardsCarried, type CarriedContent } from "./detect.js";
import { getUserById } from "../../accounts/users.js";
import { memberIdOf } from "../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { operatorMode } from "../operator-mode.js";
import { ownPersonalBoardOf, recordMarks } from "./marks.js";
import { employeeStanding } from "./personal-employees.js";

/**
 * The private-board notice (FR-077): what a session is told whenever the gateway hands it private-board content, in its
 * instructions or in a tool result. What counts as private is the detector's to say (detect.ts).
 */

export const PRIVATE_NOTICE_KEY = "privateNotice";
/** Where an answer that is a list carries the notice, URI-encoded. */
export const PRIVATE_NOTICE_HEADER = wireHeader("private-notice");

/** What a person's own employee is told of its person's board, which is not what anyone else is told of a private one (rule 8). */
const OWN_BOARD_NOTICE = (board: string): string =>
  `PRIVATE BOARD "${board}": this is the personal board of the person you work for, and you are their own employee. `
  + "You may pass on what you read of it, in your own words, to a colleague who needs it, and only what they need to do their part. "
  + "Do not write it into shared notes, skills, labels or any other place everyone reads, and never pass on what you read from a private board shared with others.";

/**
 * The notice for this content, or undefined when it carries nothing private. `viewer` is the session that is told: a person's
 * own employee is told of its own board that it is its person's to speak of (call C84), and of any other private board as
 * everyone is.
 */
export function privateNotice(db: DatabaseType, content: CarriedContent, viewer?: string): string | undefined {
  const boards = privateBoardsCarried(db, content);
  if (boards.length === 0) return undefined;
  const own = viewer ? ownPersonalBoardOf(db, viewer) : undefined;
  const others = boards.filter((board) => board !== own);
  const ownNotice = own !== undefined && others.length < boards.length ? OWN_BOARD_NOTICE(own) : undefined;
  const named = others.map((board) => `"${board}"`).join(", ");
  const standard = others.length === 0 ? undefined
    : `PRIVATE BOARD ${named}: this carries content from a private board, which only its members may read. `
      + "Do not write it into shared notes or memory, onto other boards, or into messages to anyone who is not a member.";
  return [standard, ownNotice].filter((text): text is string => text !== undefined).join(" ");
}

/** What a person's own employee is told when it starts: whose it is, to pass on only what the other needs, and never from a private board shared with others. */
export function personalEmployeeBrief(db: DatabaseType, employee: string): string | undefined {
  const standing = employeeStanding(db, employee);
  if (standing.kind !== "personal") return undefined;
  const mode = operatorMode(db);
  const userId = standing.person === OPERATOR_ASSIGNEE ? (mode.closed ? mode.account : null) : memberIdOf(standing.person);
  const name = (userId ? getUserById(db, userId)?.displayName : undefined) ?? "the operator";
  return `## Whose employee you are
You are ${name}'s own employee, and you work for them alone. You read their personal board and calendar as they do. What you read of those is theirs to speak of, and you may pass it on in your own words to a colleague you hand work to or a person who needs it, as they could: say only what the other needs to do their part, nothing more. Never pass on anything you read from a private board that is shared with others, and never write what you read into shared notes, skills, labels or any other place everyone reads. A colleague you hand work to does not get access to your person's things by being told of them.`;
}

/** The notice as the opening paragraph of instructions, or nothing. */
export function privateNoticePrefix(db: DatabaseType, content: CarriedContent, viewer?: string): string {
  const notice = privateNotice(db, content, viewer);
  return notice ? `${notice}\n\n` : "";
}

/**
 * What starts a session whose instructions name these Todos: the notice first (FR-077), and the boards' marks on the
 * session as its row is written (FR-078), so what it then writes and who may read it are held to them from its first turn.
 */
export function carrying(db: DatabaseType, todos: readonly string[], prompt: string): { prompt: string; onCreated(sessionId: string): void } {
  const content = { todos: [...todos] };
  return {
    prompt: privateNoticePrefix(db, content) + prompt,
    onCreated: (sessionId) => recordMarks(db, sessionId, privateBoardsCarried(db, content)),
  };
}
