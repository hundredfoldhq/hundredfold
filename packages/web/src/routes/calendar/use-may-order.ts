import { useMember, useMemberGrants } from "@/hooks/use-principal"

/**
 * Whether this person may change what a Todo or a repeat on a board comes after, which is what its schedule takes:
 * the operator anywhere, and a member who collaborates on the board. The gateway checks every write again.
 */
export function useMayOrderOn(): (board: string | undefined) => boolean {
  const member = useMember()
  const grants = useMemberGrants()
  return (board) => !member || (grants ?? []).some((grant) => grant.department === board && grant.role !== "viewer")
}

export const useMayOrder = (board: string | undefined): boolean => useMayOrderOn()(board)
