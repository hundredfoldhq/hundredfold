import type { Database as DatabaseType } from "better-sqlite3";
import { getGrant } from "../accounts/board-members.js";
import { ownerVisibility } from "../accounts/member-visibility.js";
import { isDepartmentArchived } from "../work-items/department-archive.js";
import { mayHoldTodo } from "../work-items/department-scope.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { getWorkItem, MAX_SUBTASK_DEPTH } from "../work-items/store.js";
import { holdsOwnerRole, personSlots, privateBoards, Visibility } from "./privacy/readable.js";

/**
 * What a repeating Todo's owner may do on its board now. Making a series takes the standing that creating a Todo there
 * does, and the owner can lose it later: every sweep asks again, so a series never writes where its owner could not.
 */

export type Standing = "write" | "read" | "none";

export function ownerStanding(db: DatabaseType, owner: string, board: string): Standing {
  const userId = memberIdOf(owner);
  const slots = personSlots(db, userId);
  if (!new Visibility(db, { kind: "person", slots }).canReadBoard(board)) return "none";
  // The operator, and any instance owner, writes on every board they read (a power over the company, whoever the operator is); a person on their own.
  if (holdsOwnerRole(db, owner) || privateBoards(db).get(board)?.personalOwner === owner) return "write";
  const role = userId === undefined ? undefined : getGrant(db, userId, board)?.role;
  if (!role) return "none";
  return role === "viewer" ? "read" : "write";
}

export interface SeriesProblem {
  code: "parent_closed" | "parent_unreadable" | "parent_too_deep" | "board_unreadable" | "board_read_only" | "board_archived" | "assignee_refused";
  message: string;
}

const PROBLEMS: Readonly<Record<SeriesProblem["code"], string>> = {
  parent_closed: "Paused: its parent Todo is closed, so it makes none. Give it another parent, or none, or delete it.",
  parent_unreadable: "Paused: its owner can no longer read its parent Todo, so it makes none. Give it another parent, or none, or delete it.",
  parent_too_deep: "Paused: its parent Todo is now too deep in the sub-Todo tree to take sub-Todos, so it makes none. Give it another parent, or none, or delete it.",
  board_unreadable: "Its owner can no longer read the board it makes Todos on, so it makes none. Move it to a board of theirs with a new title, or delete it.",
  board_read_only: "Its owner may no longer add Todos to its board, so it makes none. Move it to a board they can add to, or delete it.",
  board_archived: "Its board is archived and takes no new Todos, so it makes none. Move it to another board, or delete it.",
  assignee_refused: "Whoever its Todos go to may no longer hold one on its board, so it makes none. Hand them to somebody else or to nobody, move it to another board, or delete it.",
};

/** Whether a calendar's owner may read a Todo; one that is gone is not. */
export function ownerReadsTodo(db: DatabaseType, owner: string, todoId: string): boolean {
  return getWorkItem(todoId) !== undefined && ownerVisibility(db, owner).canReadTodo(todoId);
}

/** Why a repeat under a Todo makes none: the Todo is closed, its owner cannot read it any more, or it has been moved so deep that it takes no sub-Todos. */
function parentProblem(db: DatabaseType, owner: string, parentId: string): "parent_closed" | "parent_unreadable" | "parent_too_deep" | undefined {
  const parent = ownerReadsTodo(db, owner, parentId) ? getWorkItem(parentId) : undefined;
  if (!parent) return "parent_unreadable";
  if (parent.status === "done" || parent.status === "cancelled") return "parent_closed";
  return parent.depth >= MAX_SUBTASK_DEPTH ? "parent_too_deep" : undefined;
}

function problemCode(db: DatabaseType, { owner, board, template, parentId }: ProblemOf): SeriesProblem["code"] | undefined {
  const parent = parentId ? parentProblem(db, owner, parentId) : undefined;
  if (parent) return parent;
  const standing = ownerStanding(db, owner, board);
  if (standing !== "write") return standing === "none" ? "board_unreadable" : "board_read_only";
  if (isDepartmentArchived(db, board)) return "board_archived";
  return mayHoldTodo(template.assignee, board) ? undefined : "assignee_refused";
}

interface ProblemOf {
  owner: string;
  board: string;
  parentId?: string | null;
  template: { assignee?: string | null };
}

/** Why a series makes nothing, or undefined when its board takes its Todos. */
export function seriesProblem(db: DatabaseType, series: ProblemOf): SeriesProblem | undefined {
  const code = problemCode(db, series);
  return code && { code, message: PROBLEMS[code] };
}
