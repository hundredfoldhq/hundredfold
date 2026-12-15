import { useState } from "react"
import { createTimeOff } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useCalendarWrite } from "../use-calendar"
import { CalendarDialog, EditorError, Field } from "./calendar-dialog"

/** Whole days with no work in them. */
export function TimeOffEditor({ day, owner, sheet, onClose }: { day: string; owner: string | undefined; sheet: boolean; onClose: () => void }) {
  const [range, setRange] = useState({ from: day, to: day })
  const write = useCalendarWrite()
  const valid = range.from !== "" && range.to >= range.from
  return (
    <CalendarDialog title="Time off" sheet={sheet} onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (valid) write.run(() => createTimeOff(owner, range.from, range.to), onClose)
        }}
      >
        <div className="grid grid-cols-2 gap-2">
          <Field label="From"><Input type="date" value={range.from} onChange={(event) => setRange({ from: event.target.value, to: event.target.value > range.to ? event.target.value : range.to })} /></Field>
          <Field label="To"><Input type="date" value={range.to} min={range.from} onChange={(event) => setRange((current) => ({ ...current, to: event.target.value }))} /></Field>
        </div>
        <p className="text-[12px] text-[var(--text-secondary)]">No work is placed on these days. Work already there is moved.</p>
        <EditorError>{valid ? write.error : "The last day is before the first"}</EditorError>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={write.pending || !valid}>Add time off</Button>
        </div>
      </form>
    </CalendarDialog>
  )
}
