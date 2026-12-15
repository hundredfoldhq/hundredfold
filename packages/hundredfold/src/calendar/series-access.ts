import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant } from "../accounts/board-members.js";
import { isDepartmentArchived } from "../work-items/department-archive.js";
import { mayHoldTodo } from "../work-items/department-scope.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { personSlots, privateBoards, Visibility } from "./privacy/readable.js";

/**
 * What a repeating Todo's owner may do on its board now. Making a series takes the standing that creating a Todo there
 * does, and the owner can lose it later: every sweep asks again, so a series never writes where its owner could not.
 */

export type Standing = "write" | "read" | "none";

export function ownerStanding(db: DatabaseType, owner: string, board: string): Standing {
  const userId = memberIdOf(owner);
  const slots = personSlots(db, userId);
  if (!new Visibility(db, { kind: "person", slots }).canReadBoard(board)) return "none";
  // The operator, and an instance owner in their place, writes on every board they read; a person on their own.
  if (userId === undefined || slots.includes(OPERATOR_ASSIGNEE) || privateBoards(db).get(board)?.personalOwner === owner) return "write";
  const role = getGrant(db, userId, board)?.role;
  if (!role) return "none";
  return role === "viewer" ? "read" : "write";
}

export interface SeriesProblem {
  code: "board_unreadable" | "board_read_only" | "board_archived" | "assignee_refused";
  message: string;
}

const PROBLEMS: Readonly<Record<SeriesProblem["code"], string>> = {
  board_unreadable: "Its owner can no longer read the board it makes Todos on, so it makes none. Move it to a board of theirs with a new title, or delete it.",
  board_read_only: "Its owner may no longer add Todos to its board, so it makes none. Move it to a board they can add to, or delete it.",
  board_archived: "Its board is archived and takes no new Todos, so it makes none. Move it to another board, or delete it.",
  assignee_refused: "Whoever its Todos go to may no longer hold one on its board, so it makes none. Hand them to somebody else or to nobody, move it to another board, or delete it.",
};

function problemCode(db: DatabaseType, { owner, board, template }: ProblemOf): SeriesProblem["code"] | undefined {
  const standing = ownerStanding(db, owner, board);
  if (standing !== "write") return standing === "none" ? "board_unreadable" : "board_read_only";
  if (isDepartmentArchived(db, board)) return "board_archived";
  return mayHoldTodo(template.assignee, board) ? undefined : "assignee_refused";
}

interface ProblemOf {
  owner: string;
  board: string;
  template: { assignee?: string | null };
}

/** Why a series makes nothing, or undefined when its board takes its Todos. */
export function seriesProblem(db: DatabaseType, series: ProblemOf): SeriesProblem | undefined {
  const code = problemCode(db, series);
  return code && { code, message: PROBLEMS[code] };
}
