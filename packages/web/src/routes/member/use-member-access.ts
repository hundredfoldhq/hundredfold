import { useEffect, useRef } from "react"
import { useQueryClient, type QueryKey } from "@tanstack/react-query"
import { useGateway } from "@/hooks/use-gateway"
import { useMemberBoards } from "@/hooks/use-member-boards"
import { MEMBER_BOARDS_KEY, useMember } from "@/hooks/use-principal"
import { forgetAllTodoPreviews } from "@/lib/todo-preview"

const isBoardsRead = (key: QueryKey): boolean => MEMBER_BOARDS_KEY.every((part, index) => key[index] === part)

/**
 * Keeps a member's open pages to what they may still read. The gateway tells their socket when their boards or roles
 * change, and every read is made again. A board that has gone from their list takes its reads with it: they are reset,
 * not invalidated, because a refetch that is now refused keeps the old answer on screen.
 */
export function useMemberAccess(): void {
  const qc = useQueryClient()
  const { subscribe, connectionSeq } = useGateway()
  const member = useMember()
  const { data: boards } = useMemberBoards()
  const held = useRef(member?.boards.map((grant) => grant.department) ?? [])

  useEffect(() => subscribe(({ event, payload }) => {
    if (event === "company:changed" && payload.entity === "access") void qc.invalidateQueries()
  }), [subscribe, qc])

  // A change made while the socket was down sent no frame this tab heard.
  useEffect(() => {
    if (connectionSeq > 0) void qc.invalidateQueries({ queryKey: MEMBER_BOARDS_KEY })
  }, [connectionSeq, qc])

  useEffect(() => {
    if (!boards) return
    const now = boards.map((board) => board.department)
    const lost = held.current.some((department) => !now.includes(department))
    held.current = now
    if (!lost) return
    forgetAllTodoPreviews()
    void qc.resetQueries({ predicate: (query) => !isBoardsRead(query.queryKey) })
  }, [boards, qc])
}
