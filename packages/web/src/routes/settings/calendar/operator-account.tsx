import { useMutation, useQueryClient } from "@tanstack/react-query"
import { setOperatorAccount, type OperatorAccountWire } from "@/lib/calendar-api"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { OPERATOR_ACCOUNT_KEY, useOperatorAccount } from "@/routes/calendar/use-calendar"
import { FieldBlock, Section } from "../shared"

const NOBODY = "nobody"

/** What the choice has done to the chosen account's own-name calendar, in words a person who never made one can follow. */
function explain(data: OperatorAccountWire): string {
  if (data.state === "merged") {
    return data.ownCalendarStaysOff
      ? "The Todos assigned to that account are planned on the Operator's calendar. Its own calendar was off already, and choosing nobody does not turn it on."
      : "That account's own calendar is part of the Operator's, and the Todos assigned to it are planned there. Nothing was deleted. Choosing nobody turns its own calendar back on, and the Operator's calendar stays on."
  }
  if (data.state === "kept" && data.ownCalendarOn === false) {
    return `That account's own calendar still holds ${data.keptFor.join(", ")} but is turned off, so it is not planning. Turn it on in the calendar settings to use what is on it, and the calendar keeps its choice between the two. Its Todos are planned on the Operator's.`
  }
  if (data.state === "kept") {
    return `That account's own calendar still holds ${data.keptFor.join(", ")}, so it stays beside the Operator's for now, and the calendar keeps its choice between the two. Its Todos are planned on the Operator's.`
  }
  return data.lapsed
    ? `The account you chose is no longer an owner. Choose again.${data.ownCalendarStaysOff ? " Its own calendar is off, so the Todos assigned to it are not planned until its owner turns that calendar on." : ""}`
    : "Until you choose, each owner account keeps its own calendar beside the Operator's."
}

/** With one owner account there is nothing to choose, unless it is being kept on for what is typed on it. */
const worthShowing = (data: OperatorAccountWire): boolean =>
  data.choices.length > 1 || data.state === "kept" || data.lapsed || data.choices.some((choice) => choice.turnsOnOperator)

/** Said before the choice is made: for these accounts the Operator's calendar, which is off, is the one that plans once theirs joins it. */
function TurnsOnOperator({ names }: { names: string[] }) {
  if (names.length === 0) return null
  return (
    <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      {`${names.join(" and ")} ${names.length === 1 ? "plans" : "plan"} on an own calendar while the Operator's is off. Choosing ${names.length === 1 ? "that account" : "one of them"} turns on the Operator's calendar, which is shared and which employees can read, and the scheduler may run on it. Choosing nobody later brings the own calendar back and leaves the Operator's on.`}
    </p>
  )
}

/**
 * Which owner account is the operator. "Operator" and an owner's own name are one person in the app's eyes, but an
 * instance may have several owner accounts, who are different people, so the gateway is told which one is you (call C60).
 */
export function OperatorAccountSection({ asked }: { asked: boolean }) {
  const qc = useQueryClient()
  // Only the operator's page has it: a board member's own calendar settings are not asked who the operator is.
  const { data } = useOperatorAccount(asked)
  const choose = useMutation({
    mutationFn: (accountId: string | null) => setOperatorAccount(accountId),
    onSuccess: (next) => qc.setQueryData(OPERATOR_ACCOUNT_KEY, next),
    onSettled: () => qc.invalidateQueries({ queryKey: ["work-items"] }),
  })
  if (!asked || !data || !worthShowing(data)) return null
  return (
    <Section title="Which account is the operator?">
      <FieldBlock>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          The Operator's calendar is shared by every owner account. Choose the account that is you, and its own calendar joins it.
        </p>
        <div className="w-[16rem] max-w-full">
          <Select value={data.accountId ?? NOBODY} onValueChange={(next) => choose.mutate(next === NOBODY ? null : next)} disabled={choose.isPending}>
            <SelectTrigger aria-label="The operator's account" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Nobody yet</SelectItem>
              {data.choices.map((choice) => <SelectItem key={choice.id} value={choice.id}>{choice.displayName}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{explain(data)}</p>
        {data.accountId !== null && data.ownCalendarStaysOff && (
          <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
            Its own calendar is off. If you choose nobody or another account, the Todos assigned to it are not planned until its owner turns that calendar on.
          </p>
        )}
        <TurnsOnOperator names={data.choices.filter((choice) => choice.turnsOnOperator).map((choice) => choice.displayName)} />
        {choose.isError && <p role="alert" className="text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">{choose.error instanceof Error ? choose.error.message : "Couldn't save that"}</p>}
      </FieldBlock>
    </Section>
  )
}
