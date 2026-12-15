import { useState } from "react"
import { createSeries, deleteSeries, patchSeries, type SeriesWire, type Weekday } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { Trash2 } from "@/components/ui/icon"
import { ToggleSwitch } from "@/routes/settings/shared"
import { CalendarDialog, EditorError, Field } from "../editors/calendar-dialog"
import { useCalendarWrite } from "../use-calendar"
import { seriesForm, seriesInput, type RepeatFreq, type SeriesForm } from "./series-form"
import { kindHint, KIND_LABEL, WEEKDAYS } from "./series-text"
import { useSeriesBoards } from "./use-series-boards"

type Change = (patch: Partial<SeriesForm>) => void

const FREQS: Array<[RepeatFreq, string]> = [["daily", "days"], ["weekly", "weeks"], ["monthly", "months"]]
const DAY_LABEL: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" }

function Choice({ label, value, options, onChange }: { label: string; value: string; options: Array<[string, string]>; onChange: (value: string) => void }) {
  return (
    <Field label={label}>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => <SelectItem key={option} value={option}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  )
}

function Days({ form, change }: { form: SeriesForm; change: Change }) {
  const toggle = (day: Weekday) => change({ days: form.days.includes(day) ? form.days.filter((one) => one !== day) : [...form.days, day] })
  return (
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="mb-1 text-[12px] font-semibold text-[var(--text-secondary)]">On</legend>
      {WEEKDAYS.map((day) => (
        <Button key={day} type="button" size="sm" variant={form.days.includes(day) ? "default" : "secondary"} aria-pressed={form.days.includes(day)} onClick={() => toggle(day)}>
          {DAY_LABEL[day]}
        </Button>
      ))}
      <p className="basis-full text-[11.5px] text-[var(--text-secondary)]">None chosen means the weekday of the first day.</p>
    </fieldset>
  )
}

function Rule({ form, change }: { form: SeriesForm; change: Change }) {
  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Repeat every"><Input inputMode="numeric" value={form.interval} onChange={(event) => change({ interval: event.target.value })} /></Field>
        <Choice label="Unit" value={form.freq} options={FREQS} onChange={(freq) => change({ freq: freq as RepeatFreq })} />
      </div>
      {form.freq === "weekly" && <Days form={form} change={change} />}
      {form.freq === "monthly" && (
        <Field label="Day of the month"><Input inputMode="numeric" placeholder="The first day's" value={form.monthDay} onChange={(event) => change({ monthDay: event.target.value })} /></Field>
      )}
    </div>
  )
}

function Timing({ form, change }: { form: SeriesForm; change: Change }) {
  const fixed = form.fixedTime !== ""
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between text-[13px] text-[var(--text-primary)]">
        <span>At a fixed time</span>
        <ToggleSwitch checked={fixed} onChange={(on) => change({ fixedTime: on ? "07:00" : "" })} ariaLabel="At a fixed time" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        {fixed && <Field label="Time"><Input type="time" step={300} value={form.fixedTime} onChange={(event) => change({ fixedTime: event.target.value })} /></Field>}
        <Field label="Estimate (minutes)"><Input inputMode="numeric" placeholder="Your default" value={form.estimateMin} onChange={(event) => change({ estimateMin: event.target.value })} /></Field>
        <Field label="Starts"><Input type="date" value={form.startsOn} onChange={(event) => change({ startsOn: event.target.value })} /></Field>
        <Field label="Ends (optional)"><Input type="date" value={form.endsOn} min={form.startsOn} onChange={(event) => change({ endsOn: event.target.value })} /></Field>
      </div>
    </div>
  )
}

function useSeriesSave(series: SeriesWire | undefined, owner: string | undefined, onClose: () => void) {
  const write = useCalendarWrite()
  const [invalid, setInvalid] = useState<string | null>(null)
  const save = (form: SeriesForm) => {
    const input = seriesInput(form)
    if (typeof input === "string") return setInvalid(input)
    setInvalid(null)
    write.run(() => (series ? confirmingPrivateMove((confirm) => (confirm ? patchSeries(series.id, input, true) : patchSeries(series.id, input))) : createSeries(owner, input)), onClose)
  }
  const remove = (closeOpen: boolean) => write.run(() => deleteSeries(series!.id, closeOpen), onClose)
  return { save, remove, pending: write.pending, error: invalid ?? write.error }
}

/** Delete: its open occurrences stay unless it is asked to close them with it. */
function DeleteSeries({ series, pending, remove }: { series: SeriesWire; pending: boolean; remove: (closeOpen: boolean) => void }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <Button type="button" variant="destructive" disabled={pending} onClick={() => setAsking(true)}><Trash2 aria-hidden />Delete</Button>
  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] p-2" role="group" aria-label="Delete this repeating Todo">
      <p className="text-[12px] text-[var(--text-primary)]">It stops making Todos. {series.openCount} open {series.openCount === 1 ? "one is" : "ones are"} left as they are{series.private ? "." : `, unless you close ${series.openCount === 1 ? "it" : "them"} too.`}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => remove(false)}>Delete, keep open ones</Button>
        {series.openCount > 0 && !series.private && <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => remove(true)}>Delete and close them</Button>}
        <Button type="button" size="sm" variant="secondary" onClick={() => setAsking(false)}>Keep it</Button>
      </div>
    </div>
  )
}

/** What saving a change does, and for one on a board its owner lost what they can do with it. */
function ChangeNote({ lost }: { lost: boolean }) {
  return (
    <>
      <p className="text-[11.5px] text-[var(--text-secondary)]">A change applies to the Todos it makes from now on, not to ones already made.</p>
      {lost && <p className="text-[11.5px] text-[var(--text-primary)]">You can no longer read its board, so its title is not shown. Give it a title and a board of yours, or delete it.</p>}
    </>
  )
}

/** Make or change a repeating Todo (FR-040, FR-047, FR-048): a change reaches only what is not yet made. */
export function SeriesEditor({ series, day, owner, sheet, onClose }: {
  series?: SeriesWire
  day: string
  owner: string | undefined
  sheet: boolean
  onClose: () => void
}) {
  const boards = useSeriesBoards()
  const [form, setForm] = useState(() => seriesForm(series, day, ""))
  const board = form.board || boards[0]?.value || ""
  const change: Change = (patch) => setForm((current) => ({ ...current, ...patch }))
  const { save, remove, pending, error } = useSeriesSave(series, owner, onClose)
  return (
    <CalendarDialog title={series ? "Edit repeating Todo" : "New repeating Todo"} sheet={sheet} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); save({ ...form, board }) }}>
        <Field label="Title"><Input value={form.title} onChange={(event) => change({ title: event.target.value })} placeholder="Weekly review" /></Field>
        <Choice label="Board" value={board} options={boards.map((option) => [option.value, option.label])} onChange={(next) => change({ board: next })} />
        <Choice label="If one is missed" value={form.kind} options={(["must_do", "skippable"] as const).map((kind) => [kind, `${KIND_LABEL[kind]}: ${kindHint(kind).toLowerCase()}`])} onChange={(kind) => change({ kind: kind as SeriesForm["kind"] })} />
        <Rule form={form} change={change} />
        <Timing form={form} change={change} />
        {form.kind === "must_do" && <Field label="Stack limit"><Input inputMode="numeric" placeholder={series ? "As it is" : "Your default"} value={form.stackLimit} onChange={(event) => change({ stackLimit: event.target.value })} /></Field>}
        {series && (
          <div className="flex items-center justify-between text-[13px] text-[var(--text-primary)]">
            <span>Paused</span>
            <ToggleSwitch checked={form.paused} onChange={(paused) => change({ paused })} ariaLabel="Paused" />
          </div>
        )}
        {series && <ChangeNote lost={series.private} />}
        <EditorError>{error}</EditorError>
        <div className="flex items-start justify-between gap-2">
          {series ? <DeleteSeries series={series} pending={pending} remove={remove} /> : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>Save</Button>
          </div>
        </div>
      </form>
    </CalendarDialog>
  )
}
