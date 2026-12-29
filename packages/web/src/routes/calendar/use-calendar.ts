import { useEffect, useState } from "react"
import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { getCalendar, getCalendarSettings, getOperatorAccount, type OperatorAccountWire } from "@/lib/calendar-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { useTimeZone } from "@/hooks/use-time-zone"
import { useAuthOptional } from "@/routes/auth-provider"
import { BoardMoveCancelled } from "@/lib/private-board-move-confirm"
import { todoWriteScope } from "@/routes/todos/task-page/todo-write-queue"
import { useCalendarUi } from "./calendar-store"
import { readBounds } from "./model"
import { todayIn } from "./time"

/** Every read of a calendar sits under the Todo lists' key, so a Todo's change reads it again too. */
export const CALENDAR_KEY = ["work-items", "calendar"] as const

export interface CalendarOwnerOption { value: string | undefined; label: string }

/** Which account is the operator, which is under no owner, so every calendar frame reads it again (use-query-invalidation.ts). */
export const OPERATOR_ACCOUNT_KEY = [...CALENDAR_KEY, null, "operator-account"] as const

export function useOperatorAccount(enabled = true) {
  return useQuery({ queryKey: OPERATOR_ACCOUNT_KEY, queryFn: getOperatorAccount, ...TODO_QUERY_FRESHNESS, enabled })
}

/**
 * Whose calendars this person may look at. An instance owner signed in as an account has two: the operator's,
 * which is what a request with no owner means (call C27), and their own. Everyone else has the one, and so has the
 * owner whose account is the operator's (call C60): its own-name calendar is the Operator's, unless something typed
 * keeps it on. The choice is not known until it has been read, and a switcher that is offered and then taken away
 * is worse than one that waits; an answer that never comes leaves it as it was before the setting.
 */
export function useCalendarOwner(): { owner: string | undefined; options: CalendarOwnerOption[] } {
  const principal = useAuthOptional()?.principal
  const { owner } = useCalendarUi()
  const account = principal?.kind === "operator" ? principal.user : undefined
  const options = useOwnerOptions(account)
  // A choice left over from someone who signed out is nobody's to make.
  return { owner: options.some((option) => option.value === owner) ? owner : undefined, options }
}

/** Whether there is no switch to offer this account: its calendar is the Operator's, or the Operator's is not its to read (call C79). */
function hasNoSwitch(data: OperatorAccountWire | undefined, account: { id: string } | undefined): boolean {
  const folded = data?.accountId === account?.id && data?.state === "merged"
  // Another owner, once the operator's account is confirmed, has no Operator calendar to switch to: theirs is the default.
  return folded || (data?.confirmed === true && data.accountId !== account?.id)
}

function useOwnerOptions(account: { id: string; displayName: string } | undefined): CalendarOwnerOption[] {
  const operatorAccount = useOperatorAccount(account !== undefined)
  const known = operatorAccount.data !== undefined || operatorAccount.isError
  if (!account || !known || hasNoSwitch(operatorAccount.data, account)) return []
  return [{ value: undefined, label: "Operator" }, { value: `user:${account.id}`, label: account.displayName }]
}

/** The calendar from `first`, the first day shown, read again when the gateway says it changed. */
export const useCalendar = (owner: string | undefined, first: string, enabled = true) => useCalendarBetween(owner, readBounds(first), enabled)

/** The read of a calendar between two days. `warm.ts` makes it before anything is drawn, so it is described once. */
export const calendarRead = (owner: string | undefined, { from, to }: { from: string; to: string }) => queryOptions({
  queryKey: [...CALENDAR_KEY, owner ?? null, from, to],
  queryFn: () => getCalendar({ owner, from, to }),
  ...TODO_QUERY_FRESHNESS,
})

export const calendarSettingsRead = (owner: string | undefined) => queryOptions({
  queryKey: [...CALENDAR_KEY, owner ?? null, "settings"],
  queryFn: () => getCalendarSettings(owner),
  ...TODO_QUERY_FRESHNESS,
})

/** How a view on the screen reads the calendar, over how it is described above: it keeps what it shows while it reads other days, and reads again as time passes (a deadline's state changes with nothing written to say so). */
export const ON_SCREEN = { placeholderData: keepPreviousData, refetchInterval: 5 * 60_000 } as const

/** The calendar between two days, both included: the Month view asks for its own weeks. */
export function useCalendarBetween(owner: string | undefined, bounds: { from: string; to: string }, enabled = true) {
  return useQuery({ ...calendarRead(owner, bounds), ...ON_SCREEN, enabled })
}

export function useCalendarSettings(owner: string | undefined, enabled = true) {
  return useQuery({ ...calendarSettingsRead(owner), enabled })
}

/** The time, a minute at a time, for the now line. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

export function useToday(): { zone: string; now: number; today: string } {
  const zone = useTimeZone()
  const now = useNow()
  return { zone, now, today: todayIn(zone, now) }
}

export const refreshCalendar = (qc: QueryClient): Promise<void> => qc.invalidateQueries({ queryKey: ["work-items"] })

export function writeError(cause: unknown): string {
  return cause instanceof ApiError && cause.message ? cause.message : "Couldn't save that change"
}

/**
 * A write on the calendar. One that touches a Todo waits in that Todo's line with every other write of it, so
 * each reads the version the one before it left.
 */
export function useCalendarWrite(todoId?: string) {
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const mutation = useMutation({
    ...(todoId ? { scope: todoWriteScope(todoId) } : {}),
    mutationFn: (job: () => Promise<unknown>) => job(),
    onMutate: () => setError(null),
    // A person who said no to the move has nothing to be told.
    onError: (cause) => setError(cause instanceof BoardMoveCancelled ? null : writeError(cause)),
    onSettled: async () => {
      await refreshCalendar(qc)
      if (todoId) await qc.invalidateQueries({ queryKey: ["work-item", todoId] })
    },
  })
  const run = (job: () => Promise<unknown>, onDone?: () => void) => mutation.mutate(job, { onSuccess: onDone })
  return { run, pending: mutation.isPending, error, clear: () => setError(null) }
}
