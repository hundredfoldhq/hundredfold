import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant } from "../accounts/board-members.js";
import { isDepartmentArchived } from "../work-items/department-archive.js";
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
  code: "board_unreadable" | "board_read_only" | "board_archived";
  message: string;
}

const PROBLEMS: Readonly<Record<SeriesProblem["code"], string>> = {
  board_unreadable: "Its owner can no longer read the board it makes Todos on, so it makes none. Move it to a board of theirs with a new title, or delete it.",
  board_read_only: "Its owner may no longer add Todos to its board, so it makes none. Move it to a board they can add to, or delete it.",
  board_archived: "Its board is archived and takes no new Todos, so it makes none. Move it to another board, or delete it.",
};

/** Why a series makes nothing, or undefined when its board takes its Todos. */
export function seriesProblem(db: DatabaseType, series: { owner: string; board: string }): SeriesProblem | undefined {
  const standing = ownerStanding(db, series.owner, series.board);
  const code = standing === "none" ? "board_unreadable" : standing === "read" ? "board_read_only"
    : isDepartmentArchived(db, series.board) ? "board_archived" : undefined;
  return code && { code, message: PROBLEMS[code] };
}
