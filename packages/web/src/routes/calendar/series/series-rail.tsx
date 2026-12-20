import { useCallback, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { CornerDownRight, UserRound } from "@/components/ui/icon"
import { useOrg } from "@/hooks/use-employees"
import { useMember } from "@/hooks/use-principal"
import type { Employee } from "@/lib/api"
import type { SeriesWire } from "@/lib/calendar-api"
import { DEFAULT_FLEX, preferredValue } from "@/lib/preferred-time"
import { formatTodoDate } from "@/lib/todo-dates"
import { priorityLabel } from "@/lib/todos"
import { ToggleSwitch } from "@/routes/settings/shared"
import { AssigneePickerContent, PriorityPickerContent } from "@/routes/todos/pickers/picker-contents"
import { RemoveButton } from "@/routes/todos/task-page/label-chip"
import { ParentPicker } from "@/routes/todos/task-page/parent-rail-row"
import { RailKicker, RailPriorityBars } from "@/routes/todos/task-page/rail-rows"
import { ChoiceEditor, PreferredTimeEditor } from "@/routes/todos/task-page/schedule/editors"
import { FieldRow } from "@/routes/todos/task-page/schedule/field-row"
import { repeatFields, type ScheduleField } from "@/routes/todos/task-page/schedule/fields"
import { useCalendarSchedules } from "@/routes/todos/task-page/schedule/use-todo-schedule"
import { useTodoById } from "@/routes/todos/use-todos"
import { useToday } from "../use-calendar"
import { DayEditor, FixedTimeOfDay, RuleEditor } from "./rule-editor"
import { laterTime, ruleOf, type SeriesForm } from "./series-form"
import { NumberRow, RowNote, ToggleRow, ValueRow, type RowState } from "./series-rows"
import { kindHint, KIND_LABEL, ruleText } from "./series-text"
import type { BoardOption } from "./use-series-boards"

/* A repeating Todo's properties, in the Todo rail's own groups, rows and pickers (props-rail.tsx, schedule-group.tsx), so a field
 * reads and is chosen the same on a Todo and on the repeat that makes it. Nothing is written from here: the rows change the form,
 * and its Save sends them. */

/** Sub-Todos nest this many levels below a root, so a Todo at this depth can take none. */
const DEPTH_CAP = 3

export type Change = (patch: Partial<SeriesForm>) => void

export interface SeriesRailProps {
  form: SeriesForm
  change: Change
  /** There already: it can be paused, and its stack limit is its own. */
  series: SeriesWire | undefined
  board: string
  boards: BoardOption[]
  owner: string | undefined
  /** The Todos it has made, which it cannot make its Todos under. */
  own: ReadonlySet<string>
  /** The title of the Todo it is opened under, which is then not read. */
  parentTitle?: string
  sheet: boolean
  /** Saves this one and starts another at a later time. */
  onAnother: () => void
}

type Rows = (id: string) => RowState
interface GroupProps extends SeriesRailProps { row: Rows; pick: Change }

/** One picker is open at a time. Choosing closes it and gives its row the focus back, or the dialog would give it to the title. */
function useRows(mobile: boolean, change: Change): { rail: React.RefObject<HTMLElement | null>; row: Rows; pick: Change } {
  const rail = useRef<HTMLElement>(null)
  const [open, setOpen] = useState<string | null>(null)
  const close = useCallback(() => {
    rail.current?.querySelector<HTMLElement>('[aria-haspopup][aria-expanded="true"]')?.focus({ preventScroll: true })
    setOpen(null)
  }, [])
  return {
    rail,
    row: (id) => ({ id, mobile, open: open === id, onOpenChange: (next) => (next ? setOpen(id) : close()) }),
    pick: (patch) => { change(patch); close() },
  }
}

function PriorityRow({ form, row, pick }: GroupProps) {
  const state = row("priority")
  return (
    <ValueRow
      {...state} label="Priority" name={`Priority, ${priorityLabel(form.priority)}`}
      picker={<PriorityPickerContent detail={{ workItem: { priority: form.priority } }} sheet={state.mobile} commit={(priority) => pick({ priority })} onDone={() => state.onOpenChange(false)} />}
    >
      <RailPriorityBars priority={form.priority} />
      {priorityLabel(form.priority)}
    </ValueRow>
  )
}

/** An agent as a Todo's rail shows the one it has, or that it has none. */
function AgentValue({ employee, name }: { employee: string; name: string }) {
  if (!employee) {
    return (
      <>
        <span className="grid size-5 flex-none place-items-center rounded-full border border-dashed border-[var(--text-quaternary)] text-[var(--text-quaternary)]"><UserRound size={11} aria-hidden /></span>
        <span className="text-[var(--text-tertiary)]">No agent</span>
      </>
    )
  }
  return (
    <>
      <EmployeeAvatar name={employee} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" />
      <span className="min-w-0 truncate pr-8">{name}</span>
    </>
  )
}

const agentName = (employee: string, employees: Employee[]): string => employees.find((one) => one.name === employee)?.displayName ?? employee

const isPersonal = (board: string, boards: BoardOption[]): true | undefined => (boards.some((option) => option.value === board && option.personal) ? true : undefined)

/** Whom its Todos go to. That is the operator's to say: a board member sees who it is, and may take them off. */
function AgentRow({ form, board, boards, change, row, pick }: GroupProps) {
  const member = useMember() !== null
  const employees = useOrg().data?.employees ?? []
  const state = row("agent")
  if (member && !form.employee && !form.was.employee) return null
  const name = agentName(form.employee, employees)
  return (
    <ValueRow
      {...state} label="Agent" name={`Agent, ${name || "No agent"}`} readOnly={member} autoFocusFirst={false}
      picker={(
        <AssigneePickerContent
          detail={{ workItem: { assignee: form.employee || null, department: board, personalBoard: isPersonal(board, boards) } }} employees={employees} sheet={state.mobile}
          commit={(employee) => pick(employee ? { employee } : { employee: "", start: false })} onDone={() => state.onOpenChange(false)}
        />
      )}
      aside={form.employee && (
        <RemoveButton label="Remove agent" testId="series-agent-clear" onClick={() => change({ employee: "", start: false })} className="absolute right-5 top-1/2 size-6 -translate-y-1/2 max-[700px]:size-[34px]" />
      )}
    >
      <AgentValue employee={form.employee} name={name} />
    </ValueRow>
  )
}

const dayValue = (day: string, zone: string): string => formatTodoDate(`${day}T00:00:00.000Z`, true, zone)

const missedField = (form: SeriesForm): ScheduleField<Partial<SeriesForm>> => ({
  key: "missed",
  label: "If one is missed",
  value: KIND_LABEL[form.kind],
  choices: (["must_do", "skippable"] as const).map((kind) => ({ key: kind, label: KIND_LABEL[kind], sub: kindHint(kind), checked: form.kind === kind, patch: { kind } })),
})

/** How often it makes one, from when to when, and what becomes of one that is missed. */
function RepeatGroup({ form, change, series, sheet, row, pick }: GroupProps) {
  const { today, zone } = useToday()
  const rule = ruleOf(form)
  const missed = missedField(form)
  return (
    <>
      <RailKicker later>Repeat</RailKicker>
      <div data-testid="series-repeat">
        <FieldRow {...row("rule")} label="Repeats" value={typeof rule === "string" ? "Not set" : ruleText(rule)} autoFocusFirst={false} wrap>
          <RuleEditor form={form} change={change} sheet={sheet} />
        </FieldRow>
        <FieldRow {...row("starts")} label="Starts" value={dayValue(form.startsOn, zone)} autoFocusFirst={false}>
          <DayEditor name="starts" today={today} value={form.startsOn} sheet={sheet} onPick={(startsOn) => pick({ startsOn })} />
        </FieldRow>
        <FieldRow {...row("ends")} label="Ends" value={form.endsOn ? dayValue(form.endsOn, zone) : "Never"} autoFocusFirst={false}>
          <DayEditor name="ends" none="Never" today={today} value={form.endsOn} min={form.startsOn} sheet={sheet} onPick={(endsOn) => pick({ endsOn })} />
        </FieldRow>
        <FieldRow {...row(missed.key)} label={missed.label} value={missed.value}><ChoiceEditor field={missed} sheet={sheet} onPick={pick} /></FieldRow>
        {form.kind === "must_do" && <NumberRow label="Stack limit" placeholder={series ? "As it is" : "Your default"} value={form.stackLimit} onChange={(stackLimit) => change({ stackLimit })} />}
        {series && <ToggleRow label="Paused" checked={form.paused} onChange={(paused) => change({ paused })} />}
      </div>
    </>
  )
}

/** What the switch says, once, in the words the gateway keeps to. */
export const START_HELP = "A change starts nobody at that moment. A Must-do starts every one it missed while the gateway was off, up to its stack limit; a Skippable one starts only the current one."

/**
 * Start the agent on each Todo (call C89): at its time, or as its day begins. It takes none of the person's time, so it is a line on
 * its day and not a block. Whom it starts is the operator's to say, so a board member is offered the switch only to turn it off.
 */
function DispatchGroup({ form, change }: GroupProps) {
  const member = useMember() !== null
  if (member && !form.start) return null
  return (
    <>
      <RailKicker later>{member ? "Start" : "Dispatch"}</RailKicker>
      <div className="flex min-h-[34px] items-center gap-[9px] text-[length:var(--text-subheadline)]">
        <span className="min-w-0 flex-1 font-medium text-[var(--text-primary)]">Start them on each one</span>
        <ToggleSwitch checked={form.start} onChange={(start) => change({ start })} ariaLabel="Start them on each one" />
      </div>
      {form.start && <RowNote>{START_HELP}</RowNote>}
    </>
  )
}

/** Its own hour, or the one it is aimed at: choosing one lets go of the other, which the pickers say. */
function TimeRows({ form, sheet, row, pick, onAnother }: GroupProps) {
  const { zone } = useToday()
  const view = { preferredTime: form.preferredTime || null, preferredFlexMin: Number(form.preferredFlex) || DEFAULT_FLEX, fixedStart: form.fixedTime || null }
  return (
    <>
      <FieldRow {...row("fixed")} label="Fixed time" value={form.fixedTime || "None"} autoFocusFirst={false}>
        <FixedTimeOfDay form={form} zone={zone} sheet={sheet} onPick={(fixedTime) => pick(fixedTime ? { fixedTime, preferredTime: "" } : { fixedTime })} />
      </FieldRow>
      {form.fixedTime !== "" && laterTime(form.fixedTime) !== undefined && (
        <div className="pb-1">
          <Button type="button" variant="secondary" size="sm" className="my-1 w-full max-[700px]:!h-11" onClick={onAnother}>Add another time</Button>
          <RowNote>A repeat has one time. Saves this one and starts another with the same settings, for a second time of day.</RowNote>
        </div>
      )}
      <FieldRow {...row("preferred")} label="Preferred time" value={preferredValue(form.preferredTime, view.preferredFlexMin)} autoFocusFirst={false} wrap>
        <PreferredTimeEditor
          view={view} zone={zone} sheet={sheet}
          onPick={({ preferredTime, preferredFlexMin }) => pick(preferredTime ? { preferredTime, preferredFlex: String(preferredFlexMin), fixedTime: "" } : { preferredTime: "" })}
        />
      </FieldRow>
    </>
  )
}

/** What the scheduler works each one from, as the Todo rail's Schedule group has it. */
function ScheduleRows(props: GroupProps) {
  const { form, owner, sheet, row, pick } = props
  const schedules = useCalendarSchedules(owner)
  return (
    <>
      <RailKicker later>Schedule</RailKicker>
      <div data-testid="series-schedule">
        {form.start && <RowNote testId="series-no-time">Its agent starts on each one, so it takes no time on your calendar. Only a fixed time is used, as the time they start.</RowNote>}
        {repeatFields(form, schedules).map((field) => (
          <FieldRow key={field.key} {...row(field.key)} label={field.label} value={field.value} readOnly={field.readOnly}>
            <ChoiceEditor field={field} sheet={sheet} onPick={pick} />
          </FieldRow>
        ))}
        <TimeRows {...props} />
      </div>
    </>
  )
}

const MONO = { fontFamily: "var(--font-code)", letterSpacing: ".04em" } as const

/** "Sub-Todo of": the Todo each one is made under, from the same search as a Todo's Parent row. With one chosen it is on that Todo's board. */
function ParentRow({ form, own, parentTitle, row, pick }: GroupProps) {
  const state = row("parent")
  // What is said of the Todo it was opened under or was just given; one the repeat already had is read.
  const [given, setGiven] = useState(parentTitle)
  const title = useTodoById(form.parentId && given === undefined ? form.parentId : null).data?.workItem.title ?? given
  return (
    <ValueRow
      {...state} quiet label="Choose the Todo it is a sub-Todo of" autoFocusFirst={false}
      name={form.parentId ? `Sub-Todo of ${form.parentId}${title ? ` ${title}` : ""}` : "Sub-Todo of: none"}
      picker={(
        <ParentPicker
          itemId="" parentId={form.parentId || null} below={own} pending={false} error={null} sheet={state.mobile} detachLabel="None: make them on a board" depthCap={DEPTH_CAP}
          onChoose={(id, todo) => {
            setGiven(todo?.title)
            pick(id && todo ? { parentId: id, board: todo.department ?? "" } : { parentId: "" })
          }}
        />
      )}
    >
      <CornerDownRight size={14} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
      {form.parentId ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="text-[11px] text-[var(--text-tertiary)]" style={MONO}>{form.parentId}</span>
          <span className="min-w-0 truncate">{title}</span>
        </span>
      ) : <span className="text-[var(--text-tertiary)]">Top level</span>}
    </ValueRow>
  )
}

function DetailsGroup(props: GroupProps) {
  const { form, board, boards, sheet, row, pick } = props
  const field: ScheduleField<Partial<SeriesForm>> = {
    key: "board",
    label: form.parentId ? "Board (its parent's)" : "Board",
    value: boards.find((option) => option.value === board)?.label ?? (board || "Not chosen"),
    choices: boards.map((option) => ({ key: option.value, label: option.label, checked: option.value === board, patch: { board: option.value } })),
  }
  return (
    <>
      <RailKicker later>Details</RailKicker>
      <FieldRow {...row(field.key)} label={field.label} value={field.value} readOnly={form.parentId !== ""}><ChoiceEditor field={field} sheet={sheet} onPick={pick} /></FieldRow>
      <ParentRow {...props} />
    </>
  )
}

export function SeriesRail(props: SeriesRailProps) {
  const { rail, row, pick } = useRows(props.sheet, props.change)
  const group = { ...props, row, pick }
  return (
    <aside ref={rail} data-testid="series-rail" className="relative rounded-[var(--radius-lg)] bg-surface-secondary p-4">
      <RailKicker>Properties</RailKicker>
      <PriorityRow {...group} />
      <AgentRow {...group} />
      <RepeatGroup {...group} />
      <DispatchGroup {...group} />
      <ScheduleRows {...group} />
      <DetailsGroup {...group} />
    </aside>
  )
}
