import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { accountsApi, type MemberEmployeeFields } from "@/lib/accounts-api"

/* A board member's own employees as `/api/member/employees` gives them (calls C88 and C96). The one question the screen asks of making one is the
 * gateway's answer in this list; making, changing and removing read it again, and the chat lists too, since they carry the same employees. */

export const MEMBER_EMPLOYEES_KEY = ["member", "employees"] as const
/** The chats' own key family (use-member-chats.ts), by its prefix: a change here is a change there. */
const CHATS = ["member", "chats"] as const

/**
 * Read again each time the page opens and each time it comes back into view: whether they may make one is the owners' to change, off this page,
 * and the app's usual five minutes of "fresh" would keep showing "ask an owner" after an owner has said yes.
 */
export function useMemberEmployees() {
  return useQuery({ queryKey: MEMBER_EMPLOYEES_KEY, queryFn: accountsApi.listMemberEmployees, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" })
}

export const MEMBER_ALLOWANCE_KEY = ["member", "employee-allowance"] as const

/** Their own use against their limit. Read fresh like the list; the page does not wait on it or fail with it. */
export function useMemberAllowance() {
  return useQuery({ queryKey: MEMBER_ALLOWANCE_KEY, queryFn: accountsApi.getMemberAllowance, retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: "always" })
}

export function useEmployeeChanges() {
  const queryClient = useQueryClient()
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: MEMBER_EMPLOYEES_KEY }), queryClient.invalidateQueries({ queryKey: CHATS })])
  return {
    make: useMutation({ mutationFn: (fields: MemberEmployeeFields) => accountsApi.makeMemberEmployee(fields), onSuccess: refresh }),
    change: useMutation({ mutationFn: ({ name, fields }: { name: string; fields: Partial<MemberEmployeeFields> }) => accountsApi.changeMemberEmployee(name, fields), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (name: string) => accountsApi.removeMemberEmployee(name), onSuccess: refresh }),
  }
}
