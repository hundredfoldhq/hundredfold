import { useState } from "react"
import { Input } from "@/components/ui/input"
import { todoDateValue } from "@/lib/todo-dates"
import type { SchedulePatchWire, TodoScheduleWire } from "@/lib/todo-schedule-api"
import { PickerNote, PickerRow } from "../../pickers/picker-shell"
import { formatMinutes, parseMinutes } from "./duration"
import type { ScheduleField } from "./fields"

/* The contents of the Schedule group's pickers, shown in the rail's popover or the phone's sheet. */

interface EditorProps {
  sheet: boolean
  onPick: (patch: SchedulePatchWire) => void
}

const inputClass = (sheet: boolean) => (sheet ? "!h-11" : undefined)

function DurationEntry({ label, custom, sheet, onPick }: EditorProps & { label: string; custom: NonNullable<ScheduleField["custom"]> }) {
  const [text, setText] = useState("")
  const minutes = parseMinutes(text)
  const valid = minutes !== null && minutes >= custom.min
  const submit = () => { if (valid) onPick(custom.patch(minutes)) }
  return (
    <div className="border-t border-[var(--separator)] px-1.5 pt-2">
      <Input
        aria-label={`${label}: another length`}
        aria-invalid={text !== "" && !valid}
        placeholder="Another: 45m or 1h 30m"
        value={text}
        data-testid="schedule-duration"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") submit() }}
        className={inputClass(sheet)}
      />
      {valid && <PickerRow sheet={sheet} label={`Set ${formatMinutes(minutes)}`} onSelect={submit} testId="schedule-duration-set" />}
    </div>
  )
}

export function ChoiceEditor({ field, sheet, onPick }: EditorProps & { field: ScheduleField }) {
  return (
    <>
      {field.choices.map((choice) => (
        <PickerRow
          key={choice.key}
          sheet={sheet}
          label={choice.label}
          sub={choice.sub}
          checked={choice.checked}
          onSelect={() => onPick(choice.patch)}
          testId={`schedule-${field.key}-${choice.key}`}
        />
      ))}
      {field.custom && <DurationEntry label={field.label} custom={field.custom} sheet={sheet} onPick={onPick} />}
    </>
  )
}

/** Why a fixed time cannot be saved yet, by the gateway's own rules. */
function fixedProblem(day: string, time: string, minutes: number | null): string | undefined {
  if (!day || !time) return "Choose a date and a time."
  if (Number(time.slice(3, 5)) % 5 !== 0) return "Start on a 5-minute step."
  if (minutes === null) return "Write the length like 45m or 1h."
  return minutes >= 5 && minutes % 5 === 0 ? undefined : "The length goes in steps of 5 minutes."
}

function FixedInput({ label, sheet, ...input }: { label: string; sheet: boolean } & React.ComponentProps<"input">) {
  return (
    <label className="flex items-center gap-2 px-1.5 py-1 text-[12.5px] font-medium text-[var(--text-secondary)]">
      <span className="w-14 flex-none">{label}</span>
      <Input {...input} className={inputClass(sheet)} />
    </label>
  )
}

export function FixedTimeEditor({ view, zone, sheet, onPick }: EditorProps & { view: TodoScheduleWire; zone: string }) {
  const stored = view.fixedStart ? todoDateValue(view.fixedStart, false, zone) : undefined
  const [day, setDay] = useState(stored?.day ?? "")
  const [time, setTime] = useState(stored?.time ?? "")
  const [length, setLength] = useState(formatMinutes(view.fixedDurationMin ?? 60))
  const minutes = parseMinutes(length)
  const problem = fixedProblem(day, time, minutes)
  return (
    <>
      <FixedInput label="Date" sheet={sheet} type="date" value={day} data-testid="schedule-fixed-date" onChange={(e) => setDay(e.target.value)} />
      <FixedInput label="Start" sheet={sheet} type="time" step={300} value={time} data-testid="schedule-fixed-time" onChange={(e) => setTime(e.target.value)} />
      <FixedInput label="Length" sheet={sheet} value={length} data-testid="schedule-fixed-length" onChange={(e) => setLength(e.target.value)} />
      <PickerNote>{problem ?? `Time zone: ${zone}`}</PickerNote>
      <PickerRow
        sheet={sheet}
        label="Save fixed time"
        disabled={problem !== undefined}
        onSelect={() => onPick({ fixedStart: `${day}T${time}`, fixedDurationMin: minutes })}
        testId="schedule-fixed-save"
      />
      {view.fixedStart && (
        <PickerRow sheet={sheet} label="Clear fixed time" onSelect={() => onPick({ fixedStart: null })} testId="schedule-fixed-clear" />
      )}
    </>
  )
}
