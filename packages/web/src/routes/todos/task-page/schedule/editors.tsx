import { useState } from "react"
import { Input } from "@/components/ui/input"
import { todoDateValue, wallClockIn } from "@/lib/todo-dates"
import type { SchedulePatchWire, TodoScheduleWire } from "@/lib/todo-schedule-api"
import { DateField } from "../../pickers/date-field"
import { PickerNote, PickerRow } from "../../pickers/picker-shell"
import { TimeField } from "../../pickers/time-field"
import { ANY_TIME_CLOCK, ANY_TIME_FLEX, DEFAULT_FLEX, FLEX_CHOICES, isAnyTime } from "@/lib/preferred-time"
import { formatMinutes, parseMinutes } from "./duration"
import type { ScheduleField } from "./fields"

/* The contents of the Schedule group's pickers, shown in the rail's popover or the phone's sheet. */

/** What is typed in a picker and not set yet: what it comes to, or what is wrong with it. */
export type Typed<P = SchedulePatchWire> = { patch: P } | { text: string; problem: string }

interface EditorProps<P = SchedulePatchWire> {
  sheet: boolean
  onPick: (patch: P) => void
  /** Told of what is typed as it is typed (undefined for nothing), for a form with a Save of its own that may be pressed first. */
  onTyped?: (typed: Typed<P> | undefined) => void
}

export const inputClass = (sheet: boolean) => (sheet ? "!h-11" : undefined)

type Custom<P> = NonNullable<ScheduleField<P>["custom"]>

const lengthAllowed = <P,>(minutes: number | null, { min, max }: Custom<P>): minutes is number => minutes !== null && minutes >= min && minutes <= (max ?? Infinity)

function typedLength<P>(text: string, custom: Custom<P>): Typed<P> | undefined {
  if (text.trim() === "") return undefined
  const minutes = parseMinutes(text)
  if (lengthAllowed(minutes, custom)) return { patch: custom.patch(minutes) }
  return { text, problem: `Write a length like 45m or 1h 30m${custom.max ? `, from ${formatMinutes(custom.min)} to ${formatMinutes(custom.max)}` : ""}.` }
}

function DurationEntry<P>({ label, custom, sheet, onPick, onTyped }: EditorProps<P> & { label: string; custom: Custom<P> }) {
  const [text, setText] = useState("")
  const minutes = parseMinutes(text)
  const valid = lengthAllowed(minutes, custom)
  const type = (next: string) => { setText(next); onTyped?.(typedLength(next, custom)) }
  const submit = () => { if (valid) onPick(custom.patch(minutes)) }
  return (
    <div className="border-t border-[var(--separator)] px-1.5 pt-2">
      <Input
        aria-label={`${label}: another length`}
        aria-invalid={text !== "" && !valid}
        placeholder="Another: 45m or 1h 30m"
        value={text}
        data-testid="schedule-duration"
        onChange={(event) => type(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter") submit() }}
        className={inputClass(sheet)}
      />
      {valid && <PickerRow sheet={sheet} label={`Set ${formatMinutes(minutes)}`} onSelect={submit} testId="schedule-duration-set" />}
    </div>
  )
}

export function ChoiceEditor<P = SchedulePatchWire>({ field, sheet, onPick, onTyped }: EditorProps<P> & { field: ScheduleField<P> }) {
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
      {field.custom && <DurationEntry label={field.label} custom={field.custom} sheet={sheet} onPick={onPick} onTyped={onTyped} />}
    </>
  )
}

/** Why a fixed time cannot be saved yet, by the gateway's own rules. */
function fixedProblem(day: string, time: string, minutes: number | null): string | undefined {
  if (!day || !/^\d{2}:\d{2}$/.test(time)) return "Choose a date and a time."
  if (minutes === null) return "Write the length like 45m or 1h."
  return minutes >= 5 && minutes % 5 === 0 ? undefined : "The length goes in steps of 5 minutes."
}

export function FixedRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-2 px-1.5 py-1 text-[12.5px] font-medium text-[var(--text-secondary)]">
      <span className="w-14 flex-none">{label}</span>
      {children}
    </label>
  )
}

/** Saving one time of the two clears the other: the pickers say so, where it will be read before it is saved. */
export const FIXED_CLEARS_PREFERRED = "Saving a fixed time clears the preferred time."
export const PREFERRED_CLEARS_FIXED = "Saving a preferred time clears the fixed time."

export function FixedTimeEditor({ view, zone, sheet, onPick }: EditorProps & { view: TodoScheduleWire; zone: string }) {
  const stored = view.fixedStart ? todoDateValue(view.fixedStart, false, zone) : undefined
  const [day, setDay] = useState(stored?.day ?? "")
  const [time, setTime] = useState(stored?.time ?? "")
  const [length, setLength] = useState(formatMinutes(view.fixedDurationMin ?? 60))
  const minutes = parseMinutes(length)
  const problem = fixedProblem(day, time, minutes)
  return (
    <>
      <FixedRow label="Date"><DateField aria-label="Date" today={wallClockIn(Date.now(), zone).day} value={day} onChange={setDay} data-testid="schedule-fixed-date" className={inputClass(sheet)} /></FixedRow>
      <FixedRow label="Start"><TimeField value={time} onChange={setTime} data-testid="schedule-fixed-time" className={inputClass(sheet)} /></FixedRow>
      <FixedRow label="Length"><Input value={length} data-testid="schedule-fixed-length" onChange={(e) => setLength(e.target.value)} className={inputClass(sheet)} /></FixedRow>
      <PickerNote>{problem ?? `Time zone: ${zone}`}</PickerNote>
      {view.preferredTime && <PickerNote>{FIXED_CLEARS_PREFERRED}</PickerNote>}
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

/** Why a time of day cannot be set yet. */
export const timeProblem = (time: string): string | undefined =>
  (/^\d{2}:\d{2}$/.test(time) && Number(time.slice(3)) % 5 === 0 ? undefined : "Choose a time, in steps of 5 minutes.")

/** Any time that day has no time of day to give: it is held with a clock that is never read or shown. */
const ANY_TIME_PATCH: SchedulePatchWire = { preferredTime: ANY_TIME_CLOCK, preferredFlexMin: ANY_TIME_FLEX }

/** Emptied, the field is a repeat's or a Todo's with no preferred time. */
function typedPreferred(time: string, preferredFlexMin: number): Typed {
  if (isAnyTime(preferredFlexMin)) return { patch: ANY_TIME_PATCH }
  if (time === "") return { patch: { preferredTime: null } }
  const problem = timeProblem(time)
  return problem ? { text: time, problem } : { patch: { preferredTime: time, preferredFlexMin } }
}

/**
 * A time of day, and how far the block may start from it: the calendar aims at it and may move from it. Any time that day has no
 * time of day, so choosing it takes the time field away and saves with none.
 */
export function PreferredTimeEditor({ view, zone, sheet, onPick, onTyped }: EditorProps & { view: Pick<TodoScheduleWire, "preferredTime" | "preferredFlexMin" | "fixedStart">; zone: string }) {
  const [flex, setFlex] = useState(view.preferredFlexMin ?? DEFAULT_FLEX)
  // What an any-time preference holds as its time is not one to show when it is moved to a time of day.
  const [time, setTime] = useState(isAnyTime(view.preferredFlexMin) ? "" : view.preferredTime ?? "")
  const any = isAnyTime(flex)
  const problem = any ? undefined : timeProblem(time)
  const aim = (next: string) => { setTime(next); onTyped?.(typedPreferred(next, flex)) }
  // Moving off any time with no time of day yet is not a time to clear: nothing is typed until one is. A field emptied by hand is.
  const spread = (next: number) => { setFlex(next); onTyped?.(isAnyTime(flex) && time === "" && !isAnyTime(next) ? undefined : typedPreferred(time, next)) }
  return (
    <>
      {!any && <FixedRow label="Around"><TimeField value={time} onChange={aim} data-testid="schedule-preferred-time" className={inputClass(sheet)} /></FixedRow>}
      <fieldset className="px-1.5 py-1">
        <legend className="mb-1 text-[12.5px] font-medium text-[var(--text-secondary)]">It may move by</legend>
        {FLEX_CHOICES.map((choice) => (
          <PickerRow
            key={choice.minutes}
            sheet={sheet}
            label={choice.label}
            checked={flex === choice.minutes}
            onSelect={() => spread(choice.minutes)}
            testId={`schedule-preferred-flex-${choice.minutes}`}
          />
        ))}
      </fieldset>
      <PickerNote>{problem ?? `Time zone: ${zone}`}</PickerNote>
      {view.fixedStart && <PickerNote>{PREFERRED_CLEARS_FIXED}</PickerNote>}
      <PickerRow
        sheet={sheet}
        label="Save preferred time"
        disabled={problem !== undefined}
        onSelect={() => onPick(any ? ANY_TIME_PATCH : { preferredTime: time, preferredFlexMin: flex })}
        testId="schedule-preferred-save"
      />
      {view.preferredTime && (
        <PickerRow sheet={sheet} label="Clear preferred time" onSelect={() => onPick({ preferredTime: null })} testId="schedule-preferred-clear" />
      )}
    </>
  )
}
