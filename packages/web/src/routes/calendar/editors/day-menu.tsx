import { useState } from "react"
import { putOverride, resetOverride } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Clock, Ellipsis, Moon, RotateCcw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import type { DayModel } from "../model"
import { dayLong } from "../time"
import { useCalendarWrite } from "../use-calendar"
import { BusyEditor } from "./busy-editor"
import { CalendarDialog, EditorError } from "./calendar-dialog"
import { overrideHeading } from "./override"

/** One day's hours: a Block time on it, no tasks, or back to normal (FR-029a). */
export function DayMenu({ day, owner, sheet }: { day: DayModel; owner: string | undefined; sheet: boolean }) {
  const [blocking, setBlocking] = useState(false)
  const zone = useTimeZone()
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
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setBlocking(true)}><Clock aria-hidden />Block time…</DropdownMenuItem>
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
      {blocking && <BusyEditor kind="block" prefill={{ day: day.day }} owner={owner} zone={zone} sheet={sheet} onClose={() => setBlocking(false)} />}
    </>
  )
}
