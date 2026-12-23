import { useState } from "react"
import { createBusy, createTimeOff, deleteBusy, patchBusy, type BusyWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Trash2 } from "@/components/ui/icon"
import { BUSY_KIND_LABEL, DAYS_OFF } from "../labels"
import { useCalendarWrite, useToday } from "../use-calendar"
import { DateField } from "../../todos/pickers/date-field"
import { TimeField } from "../../todos/pickers/time-field"
import { busyForm, busyInput, DEFAULT_BUFFER, editorKindOf, onDay, type BusyForm, type EditorKind, type Prefill, type RepeatChoice } from "./busy-form"
import { CalendarDialog, EditorError, EditorFoot, Field } from "./calendar-dialog"

const REPEATS: Array<[RepeatChoice, string]> = [["none", "Does not repeat"], ["daily", "Every day"], ["weekly", "Every week"], ["monthly", "Every month"]]
const BUFFERS = ["0", "5", "10", "15", "20", "30", "45", "60"]
const NOTE_MAX = 500

type Change = (patch: Partial<BusyForm>) => void

/** What each editor is called, and what it says about the time it holds. */
const KINDS: Record<EditorKind, { name: string; title: string; hint: string; placeholder: string }> = {
  block: {
    name: BUSY_KIND_LABEL.block, title: "Title (optional)", placeholder: "Writing",
    hint: "No work is placed in this time, and nothing is kept free around it. One stretch of one day.",
  },
  unavailable: {
    name: BUSY_KIND_LABEL.unavailable, title: "Title (optional)", placeholder: "School run",
    hint: "No work is placed in this time. Buffers keep work off before and after it.",
  },
  event: {
    name: BUSY_KIND_LABEL.event, title: "Title", placeholder: "Team meeting",
    hint: "A fixed event keeps work out of its time and the usual buffers around it. It is not sent to Google Calendar.",
  },
  days_off: {
    name: DAYS_OFF, title: "", placeholder: "",
    hint: "No work is placed on these days. Work already there is moved.",
  },
}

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

function Times({ form, change, kind }: { form: BusyForm; change: Change; kind: EditorKind }) {
  const { today } = useToday()
  if (kind === "days_off") {
    return (
      <div className="grid grid-cols-2 gap-2">
        <Field label="From"><DateField aria-label="From" today={today} value={form.day} onChange={(day) => change({ ...onDay(form, day), lastDay: day > form.lastDay ? day : form.lastDay })} /></Field>
        <Field label="To"><DateField aria-label="To" today={today} value={form.lastDay} min={form.day} onChange={(lastDay) => change({ lastDay })} /></Field>
      </div>
    )
  }
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <div className="col-span-2"><Field label="Day"><DateField aria-label="Day" today={today} value={form.day} onChange={(day) => change(onDay(form, day))} /></Field></div>
      <Field label="Start"><TimeField value={form.start} onChange={(start) => change({ start })} /></Field>
      {/* The length of each choice is worth saying only where it ends on the day it starts. */}
      <Field label="End"><TimeField end after={form.endsOn === null ? form.start : undefined} value={form.end} onChange={(end) => change({ end })} /></Field>
      {form.endsOn !== null && (
        <Field label="Ends on"><DateField aria-label="Ends on" today={today} value={form.endsOn} min={form.day} onChange={(endsOn) => change({ endsOn })} /></Field>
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
      <p className="cal-said2 mt-1.5">Work is kept out of the buffers.</p>
    </fieldset>
  )
}

function useBusySave(busy: BusyWire | undefined, owner: string | undefined, zone: string, kind: EditorKind, onClose: () => void) {
  const write = useCalendarWrite()
  const [invalid, setInvalid] = useState<string | null>(null)
  const save = (form: BusyForm) => {
    const input = busyInput(form, busy, zone, kind)
    if (typeof input === "string") return setInvalid(input)
    setInvalid(null)
    // New days off that do not repeat go by their own route, which names them; a repeating one, changing and deleting are the same as for the others.
    if (!busy && kind === "days_off" && !input.repeat) return write.run(() => createTimeOff(owner, form.day, form.lastDay, form.note.trim() || undefined), onClose)
    write.run(() => (busy ? patchBusy(busy.id, input) : createBusy(owner, input)), onClose)
  }
  const remove = () => write.run(() => deleteBusy(busy!.id), onClose)
  return { save, remove, pending: write.pending, error: invalid ?? write.error }
}

/**
 * Add or change blocked time (T049): a Block time, an Unavailable, a Fixed event or Days off, each with an optional note
 * on why. A stored one is opened as what it is; a new one as the `kind` it is made as, with `prefill` already in it.
 */
export function BusyEditor({ busy, kind = "unavailable", day, prefill, owner, zone, sheet, onClose }: {
  busy?: BusyWire
  kind?: EditorKind
  day?: string
  prefill?: Prefill
  owner: string | undefined
  zone: string
  sheet: boolean
  onClose: () => void
}) {
  const shape = busy ? editorKindOf(busy) : kind
  const [opened] = useState(() => busyForm(busy, day ?? prefill?.day ?? "", zone, shape, prefill))
  const [form, setForm] = useState(opened)
  const change: Change = (patch) => setForm((current) => ({ ...current, ...patch }))
  const { save, remove, pending, error } = useBusySave(busy, owner, zone, shape, onClose)
  const words = KINDS[shape]
  return (
    <CalendarDialog title={busy ? `Edit ${words.name.toLowerCase()}` : words.name} sheet={sheet} onClose={onClose} changed={form !== opened}>
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); save(form) }}>
        {shape !== "days_off" && (
          <Field label={words.title}><Input value={form.title} onChange={(event) => change({ title: event.target.value })} placeholder={words.placeholder} /></Field>
        )}
        <Times form={form} change={change} kind={shape} />
        {shape !== "block" && (
          <Choice label="Repeat" value={form.repeat} options={REPEATS} onChange={(repeat) => change({ repeat: repeat as RepeatChoice })} />
        )}
        {shape === "unavailable" && <Buffers form={form} change={change} />}
        <Field label="Note (optional)">
          <Input value={form.note} maxLength={NOTE_MAX} onChange={(event) => change({ note: event.target.value })} placeholder="Why this time is blocked" />
        </Field>
        <p className="cal-said2">{words.hint}</p>
        <EditorError>{error}</EditorError>
        <EditorFoot className="items-center">
          {busy ? (
            <Button type="button" variant="destructive-soft" disabled={pending} onClick={remove}><Trash2 aria-hidden />Delete</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>Save</Button>
          </div>
        </EditorFoot>
      </form>
    </CalendarDialog>
  )
}
