import { useState } from "react"
import { putOverride, resetOverride } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { ArrowRight, Clock, Ellipsis, Moon, RotateCcw, X } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import type { DayModel } from "../model"
import { dayLong } from "../time"
import { useCalendarWrite } from "../use-calendar"
import { CalendarDialog, EditorError, Field } from "./calendar-dialog"
import { OVERRIDE_DEFAULTS, OVERRIDE_TITLE, overrideHeading, overrideRanges, type TimedOverride } from "./override"

interface DayProps { day: string; owner: string | undefined; sheet: boolean; onClose: () => void }

export function OverrideEditor({ kind, day, calendarZone, owner, sheet, onClose }: DayProps & { kind: TimedOverride; calendarZone: string }) {
  const zone = useTimeZone()
  const [[from, to], setTimes] = useState(OVERRIDE_DEFAULTS[kind])
  const [invalid, setInvalid] = useState<string | null>(null)
  const write = useCalendarWrite()
  const save = () => {
    const ranges = overrideRanges(kind, from, to)
    if (typeof ranges === "string") return setInvalid(ranges)
    setInvalid(null)
    write.run(() => putOverride(owner, day, kind, ranges), onClose)
  }
  return (
    <CalendarDialog title={`${OVERRIDE_TITLE[kind]} · ${dayLong(day)}`} sheet={sheet} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); save() }}>
        <div className="grid grid-cols-2 gap-2">
          {kind !== "stop_early" && (
            <Field label={kind === "block" ? "From" : "Start at"}><Input type="time" value={from} onChange={(event) => setTimes([event.target.value, to])} /></Field>
          )}
          {kind !== "start_later" && (
            <Field label={kind === "block" ? "To" : "Stop at"}><Input type="time" value={to} onChange={(event) => setTimes([from, event.target.value])} /></Field>
          )}
        </div>
        <p className="text-[12px] text-[var(--text-secondary)]">This day only. It replaces any other change to the day, and never adds hours.
          {calendarZone !== zone && ` Times are in ${calendarZone}, the calendar's zone.`}
        </p>
        <EditorError>{invalid ?? write.error}</EditorError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={write.pending}>Save</Button>
        </div>
      </form>
    </CalendarDialog>
  )
}

/** One day's hours: start later, stop early, block a time, no tasks, or back to normal (FR-029a). */
export function DayMenu({ day, owner, sheet }: { day: DayModel; owner: string | undefined; sheet: boolean }) {
  const [editing, setEditing] = useState<TimedOverride | null>(null)
  const write = useCalendarWrite()
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`Change ${dayLong(day.day)}`} className="max-[700px]:!size-11">
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>{overrideHeading(day.day)}</DropdownMenuLabel>
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setEditing("start_later")}><Clock aria-hidden />Start later…</DropdownMenuItem>
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setEditing("stop_early")}><ArrowRight aria-hidden />Stop early…</DropdownMenuItem>
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setEditing("block")}><X aria-hidden />Block a time…</DropdownMenuItem>
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => write.run(() => putOverride(owner, day.day, "off", []))}><Moon aria-hidden />No tasks</DropdownMenuItem>
          {day.override && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => write.run(() => resetOverride(owner, day.day))}><RotateCcw aria-hidden />Reset to normal hours</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {write.error && (
        <CalendarDialog title={`Couldn't change ${dayLong(day.day)}`} sheet={sheet} onClose={write.clear}>
          <EditorError>{write.error}</EditorError>
          <Button variant="secondary" onClick={write.clear} className="self-end">Close</Button>
        </CalendarDialog>
      )}
      {editing && <OverrideEditor kind={editing} day={day.day} calendarZone={day.calendarZone} owner={owner} sheet={sheet} onClose={() => setEditing(null)} />}
    </>
  )
}
