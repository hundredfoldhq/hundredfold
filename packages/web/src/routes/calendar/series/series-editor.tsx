import { useState } from "react"
import { createSeries, deleteSeries, patchSeries, type SeriesWire, type Weekday } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { Trash2 } from "@/components/ui/icon"
import { FLEX_CHOICES } from "@/lib/preferred-time"
import { ToggleSwitch } from "@/routes/settings/shared"
import { CalendarDialog, EditorError, EditorFoot, Field } from "../editors/calendar-dialog"
import { useOrg } from "@/hooks/use-employees"
import { useMember } from "@/hooks/use-principal"
import { offeredEmployees } from "../../todos/own-employees"
import { ParentField } from "./parent-field"
import { useCalendarWrite, useToday } from "../use-calendar"
import { DateField } from "../../todos/pickers/date-field"
import { TimeField } from "../../todos/pickers/time-field"
import { laterTime, seriesForm, seriesInput, type RepeatFreq, type SeriesForm } from "./series-form"
import { kindHint, KIND_LABEL, WEEKDAYS } from "./series-text"
import { useSeriesBoards, type BoardOption } from "./use-series-boards"

type Change = (patch: Partial<SeriesForm>) => void

const UNITS: Array<[RepeatFreq, string]> = [["daily", "day"], ["weekly", "week"], ["monthly", "month"]]
/** "Every 1 day", and "every 2 days". */
const unitsFor = (interval: string): Array<[string, string]> => UNITS.map(([freq, unit]) => [freq, interval.trim() === "1" ? unit : `${unit}s`])
const DAY_LABEL: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" }

function Choice({ label, value, options, onChange, disabled }: { label: string; value: string; options: Array<[string, string]>; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <Field label={label}>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => <SelectItem key={option} value={option}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  )
}

/** What becomes of a missed one, as two cards with room to say what each does. */
function Kind({ form, change }: { form: SeriesForm; change: Change }) {
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2">
      <legend className="mb-1 text-[12px] font-semibold text-[var(--text-secondary)]">If one is missed</legend>
      {(["must_do", "skippable"] as const).map((kind) => (
        <label
          key={kind}
          className="flex min-h-11 cursor-pointer items-start gap-2 rounded-[var(--radius-lg)] border border-[var(--separator)] p-2.5 has-[:checked]:border-[var(--accent)] has-[:checked]:bg-[var(--accent-soft)] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--accent)]"
        >
          <input type="radio" name="series-kind" value={kind} aria-label={KIND_LABEL[kind]} aria-describedby={`series-kind-${kind}`} checked={form.kind === kind} onChange={() => change({ kind })} className="mt-0.5 size-4 flex-none accent-[var(--accent)] outline-none" />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold text-[var(--text-primary)]">{KIND_LABEL[kind]}</span>
            <span id={`series-kind-${kind}`} className="block text-[12px] text-[var(--text-secondary)]">{kindHint(kind)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

function Days({ form, change }: { form: SeriesForm; change: Change }) {
  const toggle = (day: Weekday) => change({ days: form.days.includes(day) ? form.days.filter((one) => one !== day) : [...form.days, day] })
  return (
    <fieldset className="flex flex-wrap gap-1.5 max-[700px]:grid max-[700px]:grid-cols-7 max-[700px]:gap-1">
      <legend className="mb-1 text-[12px] font-semibold text-[var(--text-secondary)]">On</legend>
      {WEEKDAYS.map((day) => (
        <Button key={day} type="button" size="sm" variant={form.days.includes(day) ? "default" : "secondary"} aria-pressed={form.days.includes(day)} onClick={() => toggle(day)} className="max-[700px]:w-full max-[700px]:!px-0">
          {DAY_LABEL[day]}
        </Button>
      ))}
      <p className="col-span-full basis-full text-[11.5px] text-[var(--text-secondary)]">None chosen means the weekday of the first day.</p>
    </fieldset>
  )
}

function Rule({ form, change }: { form: SeriesForm; change: Change }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Repeat every"><Input inputMode="numeric" value={form.interval} onChange={(event) => change({ interval: event.target.value })} /></Field>
        <Choice label="Unit" value={form.freq} options={unitsFor(form.interval)} onChange={(freq) => change({ freq: freq as RepeatFreq })} />
      </div>
      {form.freq === "weekly" && <Days form={form} change={change} />}
      {form.freq === "monthly" && (
        <Field label="Day of the month"><Input inputMode="numeric" placeholder="The first day's" value={form.monthDay} onChange={(event) => change({ monthDay: event.target.value })} /></Field>
      )}
    </div>
  )
}

/** What a repeat's one time of the two says, once: the editor's words for it, which the calendar's docs repeat. */
export const ONE_TIME_HELP = "A repeat has a fixed time or a time to aim at, not both: turning on one turns the other off."

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="flex items-center justify-between text-[13px] text-[var(--text-primary)]">
      <span>{label}</span>
      <ToggleSwitch checked={checked} onChange={onChange} ariaLabel={label} />
    </div>
  )
}

/** The time of a repeat, once it has one: where it is fixed, or where it is aimed and how far it may move. */
function TimeFields({ form, change, kind, another }: { form: SeriesForm; change: Change; kind: "fixed" | "around" | null; another?: () => void }) {
  if (kind === "around") {
    return (
      <>
        <Field label="Around"><TimeField value={form.preferredTime} onChange={(preferredTime) => change({ preferredTime })} data-testid="series-preferred-time" /></Field>
        <Choice label="It may move by" value={form.preferredFlex} options={FLEX_CHOICES.map((choice) => [String(choice.minutes), choice.label])} onChange={(preferredFlex) => change({ preferredFlex })} />
      </>
    )
  }
  if (kind !== "fixed") return null
  return (
    <>
      <Field label="Time"><TimeField value={form.fixedTime} onChange={(fixedTime) => change({ fixedTime })} /></Field>
      {another && laterTime(form.fixedTime) !== undefined && (
        <div className="col-span-2 flex flex-col gap-1">
          <Button type="button" variant="secondary" size="sm" className="self-start max-[700px]:!h-11" onClick={another}>Add another time</Button>
          <p className="text-[11.5px] text-[var(--text-secondary)]">A repeat has one time. Saves this one and starts another with the same settings, for a second time of day.</p>
        </div>
      )}
    </>
  )
}

function Timing({ form, change, another }: { form: SeriesForm; change: Change; another?: () => void }) {
  const { today } = useToday()
  // Held apart from the times, which are empty for a moment while another is typed. A repeat has one: turning on one turns the other off.
  const [kind, setKind] = useState<"fixed" | "around" | null>(form.fixedTime !== "" ? "fixed" : form.preferredTime !== "" ? "around" : null)
  const choose = (next: "fixed" | "around", on: boolean) => {
    setKind(on ? next : null)
    change(on ? (next === "fixed" ? { fixedTime: "07:00", preferredTime: "" } : { preferredTime: "12:00", fixedTime: "" }) : { fixedTime: "", preferredTime: "" })
  }
  return (
    <div className="flex flex-col gap-2.5">
      <Toggle label="At a fixed time" checked={kind === "fixed"} onChange={(on) => choose("fixed", on)} />
      <Toggle label="Around a time" checked={kind === "around"} onChange={(on) => choose("around", on)} />
      <p className="text-[11.5px] text-[var(--text-secondary)]" data-testid="series-one-time">{ONE_TIME_HELP}</p>
      <div className="grid grid-cols-2 gap-2">
        <TimeFields form={form} change={change} kind={kind} another={another} />
        <div className={kind === "fixed" ? undefined : "col-span-2"}>
          <Field label="Estimate (minutes)"><Input inputMode="numeric" placeholder="Your default" value={form.estimateMin} onChange={(event) => change({ estimateMin: event.target.value })} /></Field>
        </div>
        <Field label="Starts"><DateField aria-label="Starts" today={today} value={form.startsOn} onChange={(startsOn) => change({ startsOn })} /></Field>
        <Field label="Ends (optional)"><DateField aria-label="Ends (optional)" placeholder="Never" clearable today={today} value={form.endsOn} min={form.startsOn} onChange={(endsOn) => change({ endsOn })} /></Field>
      </div>
    </div>
  )
}

/** What the switch says, once, in the words the gateway keeps to. */
export const START_HELP = "A change starts nobody at that moment. A Must-do starts every one it missed while the gateway was off, up to its stack limit; a Skippable one starts only the current one."

/**
 * Start an employee on each Todo (call C89): at its time, or as its day begins. It takes none of the person's time, so it is a
 * line on its day and not a block. Whom it starts is the operator's to say. A board member is offered the switch, and their own
 * employees to start, on their personal board; anywhere else only to turn it off.
 */
function StartThem({ form, change, board, personal }: { form: SeriesForm; change: Change; board: string; personal: boolean }) {
  const member = useMember() !== null
  const chooses = !member || personal
  if (!chooses && !form.start) return null
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-[13px] text-[var(--text-primary)]">
        <span>Start them on each one</span>
        <ToggleSwitch checked={form.start} onChange={(start) => change({ start })} ariaLabel="Start them on each one" />
      </div>
      {form.start && chooses && <StartWhom named={form.employee} onChange={(employee) => change({ employee })} board={board} personal={personal} member={member} />}
      <p className="text-[11.5px] text-[var(--text-secondary)]">{START_HELP}</p>
    </div>
  )
}

const startPlaceholder = (offered: number, member: boolean): string => {
  if (offered > 0) return "Choose an employee"
  return member ? "You have no employees of your own yet" : "No employee to start"
}

/** Whom it starts: the board's employees, and one it already names, whoever it is. A member is offered their own and no other: the gateway refuses the rest. */
function StartWhom({ named, onChange, board, personal, member }: { named: string; onChange: (employee: string) => void; board: string; personal: boolean; member: boolean }) {
  const org = useOrg()
  const employees = offeredEmployees(org.data?.employees ?? [], { department: board, ...(personal ? { personalBoard: true as const } : {}) })
  const own = employees.some((employee) => employee.name === named)
  const kept = !member && named && !own ? [{ name: named, displayName: named }] : []
  const shown = member && !own ? undefined : named || undefined
  return (
    <Field label="Employee">
      <Select value={shown} onValueChange={onChange}>
        <SelectTrigger aria-label="Employee to start" className="w-full"><SelectValue placeholder={startPlaceholder(employees.length, member)} /></SelectTrigger>
        <SelectContent>
          {[...kept, ...employees].map((employee) => <SelectItem key={employee.name} value={employee.name}>{employee.displayName}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  )
}

function useSeriesSave(series: SeriesWire | undefined, owner: string | undefined, onClose: () => void) {
  const write = useCalendarWrite()
  const [invalid, setInvalid] = useState<string | null>(null)
  /** `then` is what happens once it is saved: by default the editor closes. */
  const save = (form: SeriesForm, then: () => void = onClose) => {
    const input = seriesInput(form)
    if (typeof input === "string") return setInvalid(input)
    setInvalid(null)
    write.run(() => (series ? confirmingPrivateMove((confirm) => (confirm ? patchSeries(series.id, input, true) : patchSeries(series.id, input))) : createSeries(owner, input)), then)
  }
  // Asked to close its open Todos too, and some could not be: that is said before the editor goes.
  const [left, setLeft] = useState(0)
  const remove = (closeOpen: boolean) => {
    let kept = 0
    write.run(async () => {
      const reply = await deleteSeries(series!.id, closeOpen)
      if (closeOpen) kept = reply.left
    }, () => (kept > 0 ? setLeft(kept) : onClose()))
  }
  return { save, remove, left, pending: write.pending, error: invalid ?? write.error }
}

/** After "Delete and close them", when some of its Todos are still open. */
function LeftOpen({ left, sheet, onClose }: { left: number; sheet: boolean; onClose: () => void }) {
  return (
    <CalendarDialog title="Repeating Todo deleted" sheet={sheet} onClose={onClose}>
      <p role="status" className="text-[13px] text-[var(--text-primary)]">
        {left === 1 ? "1 of its Todos is still open. It has open sub-Todos, or is on a board you can't change." : `${left} of its Todos are still open. They have open sub-Todos, or are on a board you can't change.`}
      </p>
      <div className="flex justify-end"><Button type="button" onClick={onClose}>Done</Button></div>
    </CalendarDialog>
  )
}

/** The employee an agent had its Todos go to, and the way to stop that. */
function Assignee({ name, form, change }: { name: string; form: SeriesForm; change: Change }) {
  return (
    <div className="flex items-center justify-between gap-2 text-[13px] text-[var(--text-primary)]">
      <span className="min-w-0 truncate">{form.unassign ? "Its Todos go to nobody" : `Its Todos go to ${name}`}</span>
      <Button type="button" size="sm" variant="secondary" onClick={() => change({ unassign: !form.unassign })}>{form.unassign ? "Undo" : "Hand them to nobody"}</Button>
    </div>
  )
}

/** What deleting does with the Todos already made. */
function deleteNote({ openCount, private: lost }: SeriesWire): string {
  if (openCount === 0) return "It stops making Todos."
  const [left, them] = openCount === 1 ? ["1 open one is left as it is", "it"] : [`${openCount} open ones are left as they are`, "them"]
  return `It stops making Todos. ${left}${lost ? "." : `, unless you close ${them} too.`}`
}

/** Delete: its open occurrences stay unless it is asked to close them with it. */
function DeleteSeries({ series, pending, remove }: { series: SeriesWire; pending: boolean; remove: (closeOpen: boolean) => void }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <Button type="button" variant="destructive-soft" disabled={pending} onClick={() => setAsking(true)}><Trash2 aria-hidden />Delete</Button>
  const one = series.openCount === 1
  return (
    <div className="flex basis-full flex-col gap-2 rounded-[var(--radius-lg)] bg-[var(--fill-tertiary)] p-2.5" role="group" aria-label="Delete this repeating Todo">
      <p className="text-[12px] text-[var(--text-primary)]">{deleteNote(series)}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="sm" variant="destructive-soft" disabled={pending} onClick={() => remove(false)}>{series.openCount === 0 ? "Delete it" : `Delete, keep ${one ? "the open one" : "open ones"}`}</Button>
        {series.openCount > 0 && !series.private && <Button type="button" size="sm" variant="destructive-soft" disabled={pending} onClick={() => remove(true)}>Delete and close {one ? "it" : "them"}</Button>}
        <Button type="button" size="sm" variant="secondary" onClick={() => setAsking(false)}>Keep it</Button>
      </div>
    </div>
  )
}

/** What saving a change does, what a full stack loses by one, and what its owner can do with one on a board they lost. */
function ChangeNote({ lost, waiting }: { lost: boolean; waiting: number }) {
  return (
    <>
      <p className="text-[11.5px] text-[var(--text-secondary)]">A change applies to the Todos it makes from now on, not to ones already made.</p>
      {waiting > 0 && <p className="text-[11.5px] text-[var(--text-primary)]">{waiting === 1 ? "1 period is" : `${waiting} periods are`} waiting for room in its stack. Pausing it, or changing when it repeats, its first day or what becomes of a missed one, gives {waiting === 1 ? "it" : "them"} up.</p>}
      {lost && <p className="text-[11.5px] text-[var(--text-primary)]">You can no longer read its board, so its title is not shown. Give it a title and a board of yours, or delete it.</p>}
    </>
  )
}

/** What only a series that is already there has: whom it hands its Todos to, whether it is paused, and what a change does. */
function Standing({ series, form, change }: { series: SeriesWire; form: SeriesForm; change: Change }) {
  return (
    <>
      {series.template.assignee && !form.start && <Assignee name={series.template.assignee} form={form} change={change} />}
      <div className="flex items-center justify-between text-[13px] text-[var(--text-primary)]">
        <span>Paused</span>
        <ToggleSwitch checked={form.paused} onChange={(paused) => change({ paused })} ariaLabel="Paused" />
      </div>
      <ChangeNote lost={series.private} waiting={series.atRisk?.waiting ?? 0} />
    </>
  )
}

/** A Todo a repeat is made under, as the editor is opened with one filled in: from that Todo's page. */
export interface ParentTodo { id: string; title: string; board: string }

interface EditorProps {
  series?: SeriesWire
  /** The Todo a new repeat is a sub-Todo of, filled in when the editor is opened from that Todo. */
  parent?: ParentTodo
  day: string
  owner: string | undefined
  sheet: boolean
  onClose: () => void
}

/**
 * Make or change a repeating Todo (FR-040, FR-047, FR-048): a change reaches only what is not yet made. A repeat has one
 * time of day (call C67); three times a day is three repeats, and **Add another time** saves this one and opens a new
 * editor with the same settings and a later time.
 */
export function SeriesEditor(props: EditorProps) {
  const [next, setNext] = useState<{ form: SeriesForm; count: number } | undefined>()
  if (!next) return <Editor {...props} onAnother={(form) => setNext({ form: { ...form, fixedTime: laterTime(form.fixedTime) ?? form.fixedTime }, count: 1 })} />
  // The same settings again, as a new repeat: its own editor, and it can be followed by another.
  return (
    <Editor
      key={next.count} {...props} series={undefined} seed={next.form}
      onAnother={(form) => setNext({ form: { ...form, fixedTime: laterTime(form.fixedTime) ?? form.fixedTime }, count: next.count + 1 })}
    />
  )
}

/** The form, and whether it is as it was opened. One begun from another's settings has those to lose from the start. */
function useSeriesForm(series: SeriesWire | undefined, day: string, seed: SeriesForm | undefined, parent: ParentTodo | undefined) {
  const [opened] = useState(() => seed ?? seriesForm(series, day, parent?.board ?? "", parent?.id ?? ""))
  const [form, setForm] = useState(opened)
  const change: Change = (patch) => setForm((current) => ({ ...current, ...patch }))
  return { form, change, changed: seed !== undefined || form !== opened }
}

/** Where its Todos are made: under a Todo, which gives them its board, or on a board. */
function Placement({ form, change, board, boards, parent, own, sheet }: { form: SeriesForm; change: Change; board: string; boards: BoardOption[]; parent: ParentTodo | undefined; own: ReadonlySet<string>; sheet: boolean }) {
  // What the field says of the Todo it was opened with or was just given; one the repeat already had is read by the field.
  const [title, setTitle] = useState(parent?.title)
  return (
    <>
      <ParentField
        parentId={form.parentId} title={title} own={own} sheet={sheet}
        onChoose={(todo) => { setTitle(todo?.title); change({ parentId: todo?.id ?? "", ...(todo ? { board: todo.board } : {}) }) }}
      />
      <Choice
        label={form.parentId ? "Board (its parent's)" : "Board"} value={board} options={boards.map((option) => [option.value, option.label])}
        onChange={(next) => change({ board: next })} disabled={form.parentId !== ""}
      />
    </>
  )
}

const NO_TODOS: ReadonlySet<string> = new Set()
/** The Todos a repeat has made. */
const ownTodos = (series: SeriesWire | undefined): ReadonlySet<string> => (series ? new Set(series.occurrences.map((occurrence) => occurrence.todoId)) : NO_TODOS)

/** The board the form is for: its own, or the first on offer unless it is under a Todo, whose board it is. */
const boardOf = (form: SeriesForm, boards: BoardOption[]): string => form.board || (form.parentId ? "" : boards[0]?.value) || ""

function Editor({ series, parent, day, owner, sheet, onClose, seed, onAnother }: EditorProps & { seed?: SeriesForm; onAnother: (form: SeriesForm) => void }) {
  const boards = useSeriesBoards(owner)
  const { form, change, changed } = useSeriesForm(series, day, seed, parent)
  const board = boardOf(form, boards)
  const personal = boards.some((option) => option.value === board && option.personal)
  const { save, remove, left, pending, error } = useSeriesSave(series, owner, onClose)
  if (left > 0) return <LeftOpen left={left} sheet={sheet} onClose={onClose} />
  return (
    <CalendarDialog title={series ? "Edit repeating Todo" : "New repeating Todo"} sheet={sheet} onClose={onClose} changed={changed}>
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); save({ ...form, board }) }}>
        <Field label="Title"><Input value={form.title} onChange={(event) => change({ title: event.target.value })} placeholder="Weekly review" /></Field>
        <Placement form={form} change={change} board={board} boards={boards} parent={parent} own={ownTodos(series)} sheet={sheet} />
        <Kind form={form} change={change} />
        <Rule form={form} change={change} />
        <Timing form={form} change={change} another={() => save({ ...form, board }, () => onAnother({ ...form, board }))} />
        <StartThem form={form} change={change} board={board} personal={personal} />
        {form.kind === "must_do" && <Field label="Stack limit"><Input inputMode="numeric" placeholder={series ? "As it is" : "Your default"} value={form.stackLimit} onChange={(event) => change({ stackLimit: event.target.value })} /></Field>}
        {series && <Standing series={series} form={form} change={change} />}
        <EditorError>{error}</EditorError>
        <EditorFoot className="flex-wrap items-start">
          {series ? <DeleteSeries series={series} pending={pending} remove={remove} /> : <span />}
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>Save</Button>
          </div>
        </EditorFoot>
      </form>
    </CalendarDialog>
  )
}
