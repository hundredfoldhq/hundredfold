import { useDepartments } from "@/hooks/use-departments"
import { departmentTitleOf } from "@/lib/department-name"
import { memberBoardTitle, useMemberBoards } from "@/hooks/use-member-boards"
import { useMember } from "@/hooks/use-principal"

export interface BoardOption { value: string; label: string }

/**
 * The boards a repeating Todo may be made on: for a member, those they may write (a collaborator or more); for the
 * operator, every board they can choose Todos for.
 */
export function useSeriesBoards(): BoardOption[] {
  const member = useMember() !== null
  const memberBoards = useMemberBoards().data
  const departments = useDepartments().data
  if (member) {
    return (memberBoards ?? []).filter((board) => board.role !== "viewer")
      .map((board) => ({ value: board.department, label: memberBoardTitle(board) }))
  }
  return (departments ?? []).filter((board) => board.selectable !== false).map((board) => ({ value: board.slug, label: departmentTitleOf(board, board.slug) }))
}
