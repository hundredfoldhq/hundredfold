import { useQuery } from "@tanstack/react-query"
import { accountsApi } from "@/lib/accounts-api"
import { MEMBER_BOARDS_KEY, useMember } from "@/hooks/use-principal"
import { departmentTitleOf } from "@/lib/department-name"

export { MEMBER_BOARDS_KEY }

/** The member's boards as the gateway has them now (the principal in auth state is only as fresh as the page load). */
export function useMemberBoards() {
  const member = useMember()
  return useQuery({ ...memberBoardsQuery, enabled: member !== null })
}

/** The options `useMemberBoards` reads with, for a hook that must pass its own client. */
export const memberBoardsQuery = { queryKey: MEMBER_BOARDS_KEY, queryFn: accountsApi.listMemberBoards, staleTime: 10_000 }

/** A board's name as the member sees it: the gateway's title when it gave one, else the slug in words. */
export function memberBoardTitle(board: { department: string; displayName?: string | null }): string {
  return departmentTitleOf(board, board.department)
}
