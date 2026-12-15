import { useState } from "react"
import { createBusy, deleteBusy, patchBusy, type BusyWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Trash2 } from "@/components/ui/icon"
import { ToggleSwitch } from "@/routes/settings/shared"
import { useCalendarWrite } from "../use-calendar"
import { busyForm, busyInput, DEFAULT_BUFFER, onDay, type BusyForm, type RepeatChoice } from "./busy-form"
import { CalendarDialog, EditorError, Field } from "./calendar-dialog"

const REPEATS: Array<[RepeatChoice, string]> = [["none", "Does not repeat"], ["daily", "Every day"], ["weekly", "Every week"], ["monthly", "Every month"]]
const BUFFERS = ["0", "5", "10", "15", "20", "30", "45", "60"]

type Change = (patch: Partial<BusyForm>) => void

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

function Times({ form, change }: { form: BusyForm; change: Change }) {
  return (
    <div className="grid grid-cols-[minmax(0,1.4fr)_1fr_1fr] gap-2">
      <Field label="Day"><Input type="date" value={form.day} onChange={(event) => change(onDay(form, event.target.value))} /></Field>
      {form.allDay ? (
        <Field label="Last day"><Input type="date" value={form.lastDay} onChange={(event) => change({ lastDay: event.target.value })} /></Field>
      ) : (
        <>
          <Field label="Start"><Input type="time" value={form.start} onChange={(event) => change({ start: event.target.value })} /></Field>
          <Field label="End"><Input type="time" value={form.end} onChange={(event) => change({ end: event.target.value })} /></Field>
          {form.endsOn !== null && (
            <Field label="Ends on"><Input type="date" value={form.endsOn} min={form.day} onChange={(event) => change({ endsOn: event.target.value })} /></Field>
          )}
        </>
      )}
    </div>
  )
}

function Buffers({ form, change }: { form: BusyForm; change: Change }) {
  const options = (value: string): Array<[string, string]> => {
    const listed = value === DEFAULT_BUFFER || BUFFERS.includes(value) ? BUFFERS : [...BUFFERS, value]
    return [[DEFAULT_BUFFER, "Default"], ...listed.map((minutes): [string, string] => [minutes, `${minutes}m`])]
  }
  return (
    <fieldset className="rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] p-2.5">
      <legend className="sr-only">Buffers</legend>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="Buffer before" value={form.before} options={options(form.before)} onChange={(before) => change({ before })} />
        <Choice label="Buffer after" value={form.after} options={options(form.after)} onChange={(after) => change({ after })} />
      </div>
      <p className="mt-1.5 text-[11.5px] text-[var(--text-secondary)]">Work is kept out of the buffers.</p>
    </fieldset>
  )
}

function useBusySave(busy: BusyWire | undefined, owner: string | undefined, zone: string, onClose: () => void) {
  const write = useCalendarWrite()
  const [invalid, setInvalid] = useState<string | null>(null)
  const save = (form: BusyForm) => {
    const input = busyInput(form, busy, zone)
    if (typeof input === "string") return setInvalid(input)
    setInvalid(null)
    write.run(() => (busy ? patchBusy(busy.id, input) : createBusy(owner, input)), onClose)
  }
  const remove = () => write.run(() => deleteBusy(busy!.id), onClose)
  return { save, remove, pending: write.pending, error: invalid ?? write.error }
}

/** Add or change a busy block, which no work is placed in (T049). */
export function BusyEditor({ busy, day, owner, zone, sheet, onClose }: {
  busy?: BusyWire
  day?: string
  owner: string | undefined
  zone: string
  sheet: boolean
  onClose: () => void
}) {
  const [form, setForm] = useState(() => busyForm(busy, day ?? "", zone))
  const change: Change = (patch) => setForm((current) => ({ ...current, ...patch }))
  const { save, remove, pending, error } = useBusySave(busy, owner, zone, onClose)
  return (
    <CalendarDialog title={busy ? "Edit busy block" : "New busy block"} sheet={sheet} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); save(form) }}>
        <Field label="Title (optional)"><Input value={form.title} onChange={(event) => change({ title: event.target.value })} placeholder="School run" /></Field>
        <div className="flex items-center justify-between text-[13px] text-[var(--text-primary)]">
          <span>All day</span>
          <ToggleSwitch checked={form.allDay} onChange={(allDay) => change({ allDay })} ariaLabel="All day" />
        </div>
        <Times form={form} change={change} />
        <Choice label="Repeat" value={form.repeat} options={REPEATS} onChange={(repeat) => change({ repeat: repeat as RepeatChoice })} />
        {!form.allDay && <Buffers form={form} change={change} />}
        <EditorError>{error}</EditorError>
        <div className="flex items-center justify-between gap-2">
          {busy ? (
            <Button type="button" variant="destructive-soft" disabled={pending} onClick={remove}><Trash2 aria-hidden />Delete</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>Save</Button>
          </div>
        </div>
      </form>
    </CalendarDialog>
  )
}
