import { useRef } from "react"
import { putOverride, resetOverride } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Ban, Ellipsis, Moon, RotateCcw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import type { DayModel } from "../model"
import { dayLong } from "../time"
import { useCalendarWrite } from "../use-calendar"
import { BusyEditor } from "./busy-editor"
import { CalendarDialog, EditorError } from "./calendar-dialog"
import { useEditor } from "./editor-host"
import { overrideHeading } from "./override"

/** One day's hours: a Block time on it, no tasks, or back to normal (FR-029a). `items` go in a menu, `after` beside it, and what
 *  they open is beside `anchor`. */
export function useDayChanges(day: DayModel, owner: string | undefined, sheet: boolean, anchor: React.RefObject<Element | null>): { items: React.ReactNode[]; after: React.ReactNode } {
  const editor = useEditor(anchor)
  const zone = useTimeZone()
  const write = useCalendarWrite()
  const block = () => editor.open((close) => <BusyEditor kind="block" prefill={{ day: day.day }} owner={owner} zone={zone} sheet={sheet} onClose={close} />)
  const items = [
    <DropdownMenuItem key="block" className="max-[700px]:min-h-11" onClick={block}><Ban aria-hidden />Block time…</DropdownMenuItem>,
    <DropdownMenuItem key="off" className="max-[700px]:min-h-11" onClick={() => write.run(() => putOverride(owner, day.day, "off", []))}><Moon aria-hidden />No tasks</DropdownMenuItem>,
    ...(day.override ? [
      <DropdownMenuSeparator key="line" />,
      <DropdownMenuItem key="reset" className="max-[700px]:min-h-11" onClick={() => write.run(() => resetOverride(owner, day.day))}><RotateCcw aria-hidden />Reset to normal hours</DropdownMenuItem>,
    ] : []),
  ]
  const after = (
    <>
      {write.error && (
        <CalendarDialog title={`Couldn't change ${dayLong(day.day)}`} sheet={sheet} onClose={write.clear}>
          <EditorError>{write.error}</EditorError>
          <Button variant="secondary" onClick={write.clear} className="self-end">Close</Button>
        </CalendarDialog>
      )}
    </>
  )
  return { items, after }
}

/** The menu of a day in the tab's heads. */
export function DayMenu({ day, owner, sheet }: { day: DayModel; owner: string | undefined; sheet: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  const { items, after } = useDayChanges(day, owner, sheet, button)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button ref={button} type="button" aria-label={`Change ${dayLong(day.day)}`} className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon pointer-coarse:!size-11"><Ellipsis size={14} aria-hidden /></button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>{overrideHeading(day.day)}</DropdownMenuLabel>
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
      {after}
    </>
  )
}
