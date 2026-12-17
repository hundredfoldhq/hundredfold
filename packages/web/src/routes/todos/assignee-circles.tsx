import { memo, useId } from "react"
import type { Employee } from "@/lib/api"
import { EmployeeAvatar, OPERATOR_DEFAULT_EMOJI } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { useOperatorSelf, type OperatorSelf } from "@/hooks/use-operator-self"
import { MemberAvatar, MemberName, useViewer } from "./attribution"
import { OPERATOR_ASSIGNEE } from "./util"

/** Which of a Todo's two assignee slots a circle is. */
export type AssignSlot = "employee" | "person"

/* Every circle sits in a `flex` wrapper (or is a `block`), never in a plain inline line box: the line box would add the font's strut
 * under a filled circle and not under an empty one, and the pair would sit a few pixels off one line. */
/* A Todo's two assignees as two small circles, the person left and the agent right, on the board card and the
 * list row, on every instance. Both are always circles, whoever or whatever they hold. They answer different questions and are set apart: the person is who is responsible,
 * the agent is who does the work. An empty slot is a dashed outline so the pair never changes width or reads as missing data. */

function EmptyCircle({ size, label, testId }: { size: number; label: string; testId: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid={testId}
      className="block flex-none rounded-full border border-dashed border-[var(--text-quaternary)]"
      style={{ width: size, height: size }}
    />
  )
}

/** The operator's badge: their own emoji, or, where exactly one owner account is the operator, that account's initials. */
export function OperatorSelfAvatar({ self, size, fontSize, round = false, className = "bg-[var(--fill-secondary)]" }: { self: OperatorSelf; size: number; fontSize?: number; round?: boolean; className?: string }) {
  const owner = self.mode === "single" ? self.owners[0] : undefined
  if (owner) return <HumanAvatar name={owner.displayName} initials={owner.initials} size={size} round={round} />
  return <EmployeeAvatar name="operator" fallback={OPERATOR_DEFAULT_EMOJI} size={size} fontSize={fontSize ?? Math.round(size * 0.55)} className={className} />
}

/** The person slot, always a circle like the agent slot beside it. The operator wears their own avatar (or, with one owner account, that account's), a board member their initials, nobody a dashed circle. */
export function PersonCircle({ person, size = 20 }: { person: string | null | undefined; size?: number }) {
  const viewer = useViewer()
  const self = useOperatorSelf(person === OPERATOR_ASSIGNEE)
  if (!person) return <EmptyCircle size={size} label="No person" testId="person-circle-empty" />
  if (person === OPERATOR_ASSIGNEE) {
    return (
      <span title={viewer === "member" ? "Operator" : self.label} data-testid="person-circle" className="flex flex-none">
        <OperatorSelfAvatar self={self} size={size} round />
      </span>
    )
  }
  return <span data-testid="person-circle" className="flex flex-none"><MemberAvatar identity={person} size={size} round /></span>
}

/** The person's name where a row spells it out: the operator reads as themselves to themselves (see `useOperatorSelf`) and "Operator" to a board member. */
export function PersonName({ person, viewer }: { person: string; viewer: "operator" | "member" }) {
  const self = useOperatorSelf(person === OPERATOR_ASSIGNEE)
  if (person === OPERATOR_ASSIGNEE) return <>{viewer === "member" ? "Operator" : self.label}</>
  return <MemberName identity={person} />
}

/** Whether the agent slot holds an agent: `@operator` in it is the legacy "needs the operator" marker, shown in the person slot. */
export function agentOf(assignee: string | null | undefined): string | null {
  return assignee && assignee !== OPERATOR_ASSIGNEE ? assignee : null
}

/** A Todo that waits on the operator while the person responsible is someone else: `@operator` holds the agent slot beside
 *  a user's row (an agent handed it over). When the operator is the person, the person slot already says so. */
export function waitsOnOperator(item: { assignee: string | null | undefined; humanAssignee?: string | null }): boolean {
  return item.assignee === OPERATOR_ASSIGNEE && item.humanAssignee !== OPERATOR_ASSIGNEE
}

/** The agent slot: an employee's avatar, the operator's when the Todo waits on them, or a dashed circle when nobody holds it. `name` is the employee's display name, when the roster has one. */
export function AgentCircle({ assignee, name, size = 20, waitsOnYou = false }: { assignee: string | null | undefined; name?: string; size?: number; waitsOnYou?: boolean }) {
  const agent = agentOf(assignee)
  if (!agent && waitsOnYou) {
    return (
      <span title="Needs the operator" data-testid="agent-circle-operator" className="flex flex-none">
        <EmployeeAvatar name="operator" fallback={OPERATOR_DEFAULT_EMOJI} size={size} fontSize={Math.round(size * 0.55)} className="bg-[var(--fill-secondary)]" />
      </span>
    )
  }
  if (!agent) return <EmptyCircle size={size} label="No agent" testId="agent-circle-empty" />
  return (
    <span title={name ?? agent} data-testid="agent-circle" className="flex flex-none">
      <EmployeeAvatar name={agent} size={size} fontSize={Math.round(size * 0.55)} className="bg-[var(--fill-secondary)]" />
    </span>
  )
}

/** The circle pair, each circle its own button where `assignId` is set: a press opens that slot's picker (the board's menu hook finds the
 *  button by `data-assign-trigger`, which holds the slot). */
function SlotButton({ slot, assignId, children }: { slot: AssignSlot; assignId: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      data-assign-trigger={slot}
      data-testid={`assign-trigger-${assignId}-${slot}`}
      aria-haspopup="menu"
      aria-label={slot === "person" ? `Assign ${assignId} to a person` : `Assign ${assignId} to an employee`}
      // The press is the circle's own: it neither lifts the card nor opens the Todo. The picker opens from the board's click handler.
      onPointerDown={(event) => event.stopPropagation()}
      // Raised above the card title's stretched hit area (card.tsx). The hit area is larger than the circle, with the margin taking it back, so the layout is the plain circles'.
      className="focus-outline relative z-[1] -m-0.5 flex-none cursor-pointer rounded-full p-0.5 outline-none max-[700px]:-m-1 max-[700px]:p-1 transition-colors duration-150 hover:bg-[var(--fill-quaternary)]"
    >
      {children}
    </button>
  )
}

/** Memoised on the strings it draws, never the roster map: a card re-renders for a title or a label, and a pair that was
 *  handed the same people has nothing new to draw. */
const CirclePair = memo(function CirclePair({ assignee, humanAssignee, agentName, size, assignId, personOwned }: {
  assignee: string | null
  humanAssignee: string | null | undefined
  agentName: string | undefined
  size: number
  assignId: string | undefined
  personOwned: boolean
}) {
  // On a personal board the person is the board's owner: shown, never offered, so the circle is the plain one with a name and no trigger.
  const viewer = useViewer()
  const nameId = useId()
  const person = personOwned && humanAssignee
    ? (
      <span role="img" aria-labelledby={nameId} className="flex flex-none">
        <PersonCircle person={humanAssignee} size={size} />
        <span id={nameId} className="sr-only"><PersonName person={humanAssignee} viewer={viewer} />, board owner</span>
      </span>
    )
    : <PersonCircle person={humanAssignee} size={size} />
  const agent = <AgentCircle assignee={assignee} name={agentName} size={size} waitsOnYou={waitsOnOperator({ assignee, humanAssignee })} />
  return (
    <span data-testid="assignee-circles" className="flex flex-none items-center gap-1">
      {assignId && !personOwned ? <SlotButton slot="person" assignId={assignId}>{person}</SlotButton> : person}
      {assignId ? <SlotButton slot="employee" assignId={assignId}>{agent}</SlotButton> : agent}
    </span>
  )
})

export function AssigneeCircles({
  assignee,
  humanAssignee,
  byName,
  size = 20,
  assignId,
  personOwned = false,
}: {
  assignee: string | null
  humanAssignee?: string | null
  byName: Map<string, Employee>
  size?: number
  /** Set (to the Todo's id) where each circle opens its own assignment picker: the person circle the person picker, the agent circle
   *  the employee picker, each a button the board's menu hook finds through its `data-assign-trigger`. Absent = plain circles. */
  assignId?: string
  /** The Todo is on a personal board: its person is the board's owner, so with `assignId` set only the employee circle is a trigger. */
  personOwned?: boolean
}) {
  const agent = agentOf(assignee)
  return <CirclePair assignee={assignee} humanAssignee={humanAssignee} agentName={agent ? byName.get(agent)?.displayName : undefined} size={size} assignId={assignId} personOwned={personOwned} />
}

/**
 * What a person choice does to the other slot, said before the operator makes it, on a Todo that waits on them: naming
 * someone else hands it on and takes it off their desk. Clearing does too when the operator is the person; beside someone
 * else's name it makes the operator the person instead. No other choice clears a slot it does not name, so nothing to say.
 */
export function personChoiceHints(item: { assignee?: string | null; humanAssignee?: string | null }, viewer: "operator" | "member"): { handsOn?: string; onClear?: string } {
  if (viewer !== "operator" || item.assignee !== OPERATOR_ASSIGNEE) return {}
  const handsOn = "Takes it off your desk"
  return { handsOn, onClear: item.humanAssignee === OPERATOR_ASSIGNEE ? handsOn : "Leaves you as the person" }
}

/** The person row's clear button's name, carrying what clearing does to the other slot when it does anything. */
export function removePersonLabel(item: { assignee?: string | null; humanAssignee?: string | null }, viewer: "operator" | "member"): string {
  const { onClear } = personChoiceHints(item, viewer)
  return onClear ? `Remove person: ${onClear.toLowerCase()}` : "Remove person"
}

/**
 * The person row's picker, offering exactly what the gateway allows: a board member never changes a Todo whose person is
 * the operator, nor one that waits on the operator (`@operator` in the agent slot): renaming would hand it on and clearing
 * would name the operator, both the operator's to do (the gateway answers 403). A viewer's role has no picker at all. On a
 * personal board the person is always the board's owner and nobody changes it, so the row is shown with no picker and no Remove.
 */
export function personRowFor<R>(
  rowFor: (row: "person") => R | undefined,
  item: { assignee?: string | null; humanAssignee?: string | null; personalBoard?: true },
  viewer: "operator" | "member",
): R | undefined {
  if (item.personalBoard) return undefined
  const operatorsToChange = item.humanAssignee === OPERATOR_ASSIGNEE || item.assignee === OPERATOR_ASSIGNEE
  return viewer === "member" && operatorsToChange ? undefined : rowFor("person")
}
