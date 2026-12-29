import { useMember } from "@/hooks/use-principal"

/** Whether this person may read that calendar, so one they may not is never asked for: a board member has their own alone. */
export function useReadsCalendar(owner: string | undefined): boolean {
  const member = useMember()
  return owner !== undefined && (!member || owner === `user:${member.user.id}`)
}
