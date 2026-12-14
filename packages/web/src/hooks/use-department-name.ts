import { useCallback, useContext, useMemo } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { departmentsQuery } from "@/hooks/use-departments"
import { memberBoardsQuery } from "@/hooks/use-member-boards"
import { useMember } from "@/hooks/use-principal"
import { departmentNameIn } from "@/lib/department-name"

/* Stands in for the app's client where a surface is drawn without one (a leaf
 * component rendered on its own): both queries are disabled against it, so it never
 * fetches and the names fall back to the slug in words. */
const NO_CLIENT = new QueryClient()

/**
 * A department's name for a surface that holds only its slug: the display name when
 * the department has one, else the slug read as words, the same as the boards.
 * The operator reads it from the department rows; a member cannot read that route,
 * so it comes from the member's own board rows, and a department that is not one of
 * them (or rows still loading) falls back to the slug in words.
 */
export function useDepartmentName(): (slug: string) => string {
  const member = useMember() !== null
  const provided = useContext(QueryClientContext)
  const client = provided ?? NO_CLIENT
  const departments = useQuery({ ...departmentsQuery, enabled: provided !== undefined && !member }, client)
  const boards = useQuery({ ...memberBoardsQuery, enabled: provided !== undefined && member }, client)
  const rows = useMemo(
    () => (member
      ? boards.data?.map((board) => ({ slug: board.department, displayName: board.displayName ?? null }))
      : departments.data),
    [member, boards.data, departments.data],
  )
  return useCallback((slug: string) => departmentNameIn(rows, slug), [rows])
}
