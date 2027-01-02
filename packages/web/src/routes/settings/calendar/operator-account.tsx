import { useMutation, useQueryClient } from "@tanstack/react-query"
import { refreshKeptOut } from "@/routes/notes/take-on/api"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { setOperatorAccount, type OperatorAccountWire } from "@/lib/calendar-api"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useAuthOptional } from "@/routes/auth-provider"
import { CALENDAR_KEY, OPERATOR_ACCOUNT_KEY, useOperatorAccount } from "@/routes/calendar/use-calendar"
import { FieldBlock, Section } from "../shared"
import { BringOverDialog } from "./bring-over-dialog"
import { ClosingDialog, type ClosingAction } from "./operator-closing-dialog"
import { InlineMessage } from "@/components/ui/inline-message"

const NOBODY = "nobody"

/** What the choice has done to the chosen account's own-name calendar, in words a person who never made one can follow. */
function explain(data: OperatorAccountWire): string {
  if (data.state === "merged") {
    return data.ownCalendarStaysOff
      ? "The Todos assigned to that account are planned on the Operator's calendar."
      : "That account's own calendar is part of the Operator's, and the Todos assigned to it are planned there. Nothing was deleted. Choosing nobody turns its own calendar back on, and the Operator's calendar stays on."
  }
  if (data.state === "kept" && data.ownCalendarOn === false) {
    return `That account's own calendar still holds ${data.keptFor.join(", ")} but is turned off, so it is not planning. Its owner can turn it on from the Calendar page, by picking their name there, to use what is on it, and the calendar keeps its choice between the two. Its Todos are planned on the Operator's.`
  }
  if (data.state === "kept") {
    return `That account's own calendar still holds ${data.keptFor.join(", ")}, so it stays beside the Operator's for now, and the calendar keeps its choice between the two. Its Todos are planned on the Operator's.`
  }
  return data.lapsed
    ? `The account you chose is no longer an owner. Choose again.${data.ownCalendarStaysOff ? " Its own calendar is off, so the Todos assigned to it are not planned until its owner turns that calendar on." : ""}`
    : "Until you choose, each owner account keeps its own calendar beside the Operator's."
}

/** With one owner account there is nothing to choose, unless it is being kept on for what is typed on it, or is still to be confirmed. */
const worthShowing = (data: OperatorAccountWire): boolean =>
  data.choices.length > 1 || data.state === "kept" || data.lapsed || data.choices.some((choice) => choice.turnsOnOperator)
  || data.confirmed || (data.choice === "chosen" && data.secondOwnerBlocked)

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

const WHAT: Record<OperatorAccountWire["events"][number]["kind"], string> = {
  chosen: "chose", confirmed: "confirmed", handed_over: "handed over to", unset: "shared everything again, choosing nobody", recovered: "recovered",
}

/** Who did something to the setting, by name where it is an account, so that one who takes the place first is seen at once. */
function whoWas(data: OperatorAccountWire, by: string): string {
  if (by === "gateway-token") return "Someone on the gateway's machine"
  if (by === "auto") return "The gateway"
  const known = data.choices.find((choice) => `user:${choice.id}` === by)
  return known?.displayName ?? (by.startsWith("user:") ? "An account that is no longer an owner, or was removed" : by)
}

/** Who the operator is, who chose and confirmed it, and what was done to the setting lately: every owner reads it. */
function History({ data }: { data: OperatorAccountWire }) {
  if (data.events.length === 0) return null
  const nameOf = (id: string | null) => data.choices.find((choice) => choice.id === id)?.displayName ?? "an account"
  return (
    <details className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
      <summary className="cursor-pointer">What was done to this</summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {data.events.map((event) => (
          <li key={event.id}>
            {`${when(event.at)}: ${whoWas(data, event.by)} ${WHAT[event.kind]}${event.accountId && event.kind !== "unset" ? ` ${nameOf(event.accountId)}` : ""}${event.detail ? ` (${event.detail})` : ""}`}
          </li>
        ))}
      </ul>
    </details>
  )
}

/** Said before the choice is made: for these accounts the Operator's calendar, which is off, is the one that plans once theirs joins it. */
function TurnsOnOperator({ names }: { names: string[] }) {
  if (names.length === 0) return null
  return (
    <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
      {`${names.join(" and ")} ${names.length === 1 ? "plans" : "plan"} on an own calendar while the Operator's is off. Choosing ${names.length === 1 ? "that account" : "one of them"} turns on the Operator's calendar, which is shared and which agents can read, and the scheduler may run on it. Choosing nobody later brings the own calendar back and leaves the Operator's on.`}
    </p>
  )
}

/** Said once the choice is confirmed: who the operator is, to the operator and to every other owner. */
function confirmedWords(data: OperatorAccountWire, isOperator: boolean): string {
  if (data.accountId === null) {
    return "The operator's account is no longer an active owner, so what is personal to the operator stays closed to every owner account until someone on the gateway's machine runs `hundredfold operator-account`."
  }
  if (isOperator) {
    return "This account is the operator's. Other owner accounts have every power over the company, and see nothing personal to you: your personal board, calendar, Google events, scheduler runs and chats."
  }
  const name = data.choices.find((choice) => choice.id === data.accountId)?.displayName ?? "Another account"
  return `${name} is the operator. You run the company as an owner, and what is personal to the operator is theirs alone. Your own calendar and personal board are yours alone, as a member's are.`
}

/** The operator's own account, once confirmed: hand the operator's place to another owner, or share everything again. */
function Controls({ others, open }: { others: OperatorAccountWire["choices"]; open: (action: ClosingAction) => void }) {
  const [handOverTo, setHandOverTo] = useState<string | null>(null)
  return (
    <div className="flex flex-wrap items-end gap-[var(--space-3)]">
      {others.length > 0 && (
        <>
          <div className="w-[14rem] max-w-full">
            <Select value={handOverTo ?? undefined} onValueChange={setHandOverTo}>
              <SelectTrigger aria-label="Hand over to" className="w-full"><SelectValue placeholder="Hand over to…" /></SelectTrigger>
              <SelectContent>{others.map((choice) => <SelectItem key={choice.id} value={choice.id}>{choice.displayName}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Button variant="secondary" disabled={handOverTo === null} onClick={() => handOverTo && open({ kind: "handover", accountId: handOverTo })}>Hand over</Button>
        </>
      )}
      <Button variant="ghost" onClick={() => open({ kind: "share" })}>Share everything again</Button>
    </div>
  )
}

function Confirmed({ data, me, open }: { data: OperatorAccountWire; me: { id: string } | undefined; open: (action: ClosingAction) => void }) {
  const isOperator = me !== undefined && data.accountId === me.id
  return (
    <>
      <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{confirmedWords(data, isOperator)}</p>
      {data.chosenBy && <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{`Chosen by ${whoWas(data, data.chosenBy)}${data.chosenAt ? `, ${when(data.chosenAt)}` : ""}.`}</p>}
      {isOperator && <Controls others={data.choices.filter((choice) => choice.id !== me.id)} open={open} />}
    </>
  )
}

/** Before it is confirmed: choose, which is only ever one's own account, and confirm it. */
function Choosing({ data, me, open }: { data: OperatorAccountWire; me: { id: string } | undefined; open: (action: ClosingAction) => void }) {
  const qc = useQueryClient()
  const choose = useMutation({
    mutationFn: (accountId: string | null) => setOperatorAccount(accountId),
    onSuccess: (next) => qc.setQueryData(OPERATOR_ACCOUNT_KEY, next),
    onSettled: () => qc.invalidateQueries({ queryKey: ["work-items"] }),
  })
  return (
    <>
      <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        {data.choices.length > 1
          ? "The Operator's calendar and personal board are shared by every owner account until you confirm which one is you. Confirming closes them to the others, and the list below says what changes first."
          : "Confirm that this account is yours before you add another owner account, so the new one does not read what is personal to you on its first day."}
      </p>
      <div className="w-[16rem] max-w-full">
        <Select value={data.accountId ?? NOBODY} onValueChange={(next) => choose.mutate(next === NOBODY ? null : next)} disabled={choose.isPending}>
          <SelectTrigger aria-label="The operator's account" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NOBODY}>Nobody yet: share everything</SelectItem>
            {data.choices.map((choice) => (
              // Only one's own account may be chosen: the other account's owner confirms theirs.
              <SelectItem key={choice.id} value={choice.id} disabled={me !== undefined && choice.id !== me.id}>{choice.displayName}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {me !== undefined && data.accountId === me.id && <div><Button onClick={() => open({ kind: "confirm", accountId: me.id })}>Confirm this is my account…</Button></div>}
      {data.choice === "lapsed" && <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">The account chosen is no longer an owner. Choose again.</p>}
      {choose.isError && <InlineMessage level="error" size="caption">{choose.error instanceof Error ? choose.error.message : "Couldn't save that"}</InlineMessage>}
    </>
  )
}

/** What the choice has done to the own-name calendar, below whichever of the two states shows. */
function Folding({ data }: { data: OperatorAccountWire }) {
  return (
    <>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{explain(data)}</p>
      {data.accountId !== null && data.ownCalendarStaysOff && (
        <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
          Its own calendar is off. If you choose nobody or another account, the Todos assigned to it are not planned until its owner turns that calendar on.
        </p>
      )}
      <TurnsOnOperator names={data.choices.filter((choice) => choice.turnsOnOperator).map((choice) => choice.displayName)} />
    </>
  )
}

/**
 * Beside the operator's account, while its own-name calendar is kept for what is typed on it: the button that moves it to the
 * Operator's (call C80). Only that account is offered it, and where several owners share the instance, only once confirmed.
 */
function BringOver({ data, me, open }: { data: OperatorAccountWire; me: { id: string } | undefined; open: () => void }) {
  if (data.state !== "kept" || me === undefined || data.accountId !== me.id) return null
  const waits = data.choices.length > 1 && !data.confirmed
  return (
    <div className="flex flex-wrap items-center justify-between gap-[var(--space-3)]" data-testid="bring-over-row">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[length:var(--text-subheadline)] text-[var(--text-primary)]">Bring over what you typed on your other calendar</span>
        <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          {waits ? "Confirm that this is your account first: until then every owner account reads the Operator's calendar, and what you typed would reach them." : `It holds ${data.keptFor.join(", ")}. Moving it shows you first exactly what will move.`}
        </span>
      </div>
      {!waits && <Button variant="secondary" onClick={open}>Bring over…</Button>}
    </div>
  )
}

/**
 * Which owner account is the operator. "Operator" and an owner's own name are one person in the app's eyes, but an
 * instance may have several owner accounts, who are different people, so the gateway is told which one is you (call C60)
 * and, once you have seen what it closes to the others, confirms it (call C79).
 */
export function OperatorAccountSection({ asked }: { asked: boolean }) {
  const qc = useQueryClient()
  const principal = useAuthOptional()?.principal
  const me = principal?.kind === "operator" ? principal.user : undefined
  // Only the operator's page has it: a board member's own calendar settings are not asked who the operator is.
  const { data } = useOperatorAccount(asked)
  const [closing, setClosing] = useState<ClosingAction | null>(null)
  const [bringing, setBringing] = useState(false)
  if (!asked || !data || !worthShowing(data)) return null
  const done = (next: OperatorAccountWire) => {
    qc.setQueryData(OPERATOR_ACCOUNT_KEY, next)
    setClosing(null)
    void qc.invalidateQueries({ queryKey: ["work-items"] })
    // The gateway's own word of this comes only while the calendar is on.
    refreshKeptOut(qc)
  }
  return (
    <Section title="Which account is the operator?">
      <FieldBlock>
        {data.confirmed ? <Confirmed data={data} me={me} open={setClosing} /> : <Choosing data={data} me={me} open={setClosing} />}
        <Folding data={data} />
        <BringOver data={data} me={me} open={() => setBringing(true)} />
        <History data={data} />
      </FieldBlock>
      {bringing && <BringOverDialog onClose={() => setBringing(false)} onMoved={() => void qc.invalidateQueries({ queryKey: CALENDAR_KEY })} />}
      {closing && <ClosingDialog action={closing} accounts={data.choices} onClose={() => setClosing(null)} onDone={done} />}
    </Section>
  )
}
