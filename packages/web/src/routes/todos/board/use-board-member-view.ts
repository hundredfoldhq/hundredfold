import { useBoardAbilities, useMember } from "@/hooks/use-principal"
import { useDepartments } from "@/hooks/use-departments"
import type { BoardId } from "./board-route"
import { useSubBoardRoot } from "./sub-board-root"
import { boardDepartmentOf } from "./board-scope"
import { useProjectBoard } from "./use-project-board"

export interface BoardMemberView {
  /** A board member's session: the operator's board controls (drag, move, pin, filters, sprints, sub-task quick-add) are off. */
  member: boolean
  /** May file a Todo here: always for the operator, collaborators and owners for a member, and nobody on an archived
   *  project's board, since the project takes none. */
  canCreate: boolean
  /** A member looking at their own personal board: where they may give a Todo to their own employee. */
  ownBoard: boolean
}

export function useBoardMemberView(board: BoardId): BoardMemberView {
  const member = useMember() !== null
  // A sub-board has no board of its own: a member holds it through the board its root Todo is on.
  const subRoot = useSubBoardRoot(board)
  // A project's abilities are its department's.
  const slug = boardDepartmentOf(board)
  const abilities = useBoardAbilities(board.kind === "subtree" ? subRoot.department : slug)
  const departments = useDepartments()
  const ownBoard = member && slug !== null && departments.data?.some((row) => row.slug === slug && row.personal === true) === true
  const archived = useProjectBoard(board).project?.archived === true
  return { member, canCreate: !archived && (!member || abilities?.canContribute === true), ownBoard }
}
