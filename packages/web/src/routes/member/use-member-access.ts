import { useEffect, useRef } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useGateway } from "@/hooks/use-gateway"
import { useMemberBoards } from "@/hooks/use-member-boards"
import { MEMBER_BOARDS_KEY, useMember } from "@/hooks/use-principal"
import { forgetAllTodoPreviews } from "@/lib/todo-preview"

/** Words held over memory entries of a board that is gone are dropped now, whether or not the Memory page is open. */
function forgetMemoryWords(userId: string | undefined, departments: readonly string[]): void {
  if (!userId) return
  const stores = new Set(departments.map((department) => `board:${department}`))
  void import("@/routes/memory/lost-stores").then(({ forgetStores }) => forgetStores(userId, (store) => stores.has(store)))
}

/** The gateway refused the read, as against failing to answer it. */
function isRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return status === 403 || status === 404
}

/** Every read again. Mention previews are cached outside React Query, so they are forgotten first. */
function readAgain(qc: QueryClient): void {
  forgetAllTodoPreviews()
  void qc.invalidateQueries()
}

/**
 * Keeps a member's open pages to what they may still read. The gateway tells their socket when their boards or roles
 * change, and every read is made again. A read that is now refused loses its answer, which a refetch alone would leave
 * on screen. What is still allowed stays mounted, so nothing half-typed on those pages is lost.
 */
export function useMemberAccess(): void {
  const qc = useQueryClient()
  const { subscribe, connectionSeq } = useGateway()
  const member = useMember()
  const { data: boards } = useMemberBoards()
  const held = useRef(member?.boards.map((grant) => grant.department) ?? [])

  useEffect(() => qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "error" || !isRefusal(event.action.error)) return
    if (event.query.state.data !== undefined) void qc.resetQueries({ queryKey: event.query.queryKey, exact: true })
  }), [qc])

  useEffect(() => subscribe(({ event, payload }) => {
    if (event === "company:changed" && payload.entity === "access") readAgain(qc)
  }), [subscribe, qc])

  // A change made while the socket was down sent no frame this tab heard.
  useEffect(() => {
    if (connectionSeq > 0) void qc.invalidateQueries({ queryKey: MEMBER_BOARDS_KEY })
  }, [connectionSeq, qc])

  useEffect(() => {
    if (!boards) return
    const now = boards.map((board) => board.department)
    const lost = held.current.filter((department) => !now.includes(department))
    held.current = now
    if (lost.length === 0) return
    forgetMemoryWords(member?.user.id, lost)
    // A page that is not open cannot ask again until it is, and would draw what it last held first.
    qc.removeQueries({ type: "inactive" })
    readAgain(qc)
  }, [boards, member?.user.id, qc])
}
