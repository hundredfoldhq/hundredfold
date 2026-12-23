import { useEffect, useRef, useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Plus, X } from "@/components/ui/icon"
import { DateField } from "../../todos/pickers/date-field"
import { TimeField } from "../../todos/pickers/time-field"
import { clickSlot, slotPrefill, type Slot } from "../grid/slot"
import { clock, clockRange, dayLong, minuteOf, zoned } from "../time"
import { useToday } from "../use-calendar"
import type { Prefill } from "./busy-form"
import { HeldFormProvider, type HeldForm } from "./calendar-dialog"
import { holdOutside, useEditor } from "./editor-host"
import { EntryEditor, EntryItems, EntryList } from "./entry-editor"
import type { MenuEntryId } from "./menu-entries"

interface AddProps { day: string; owner: string | undefined; zone: string }

/** The + of the calendar: what can be made, from the list the menu of an empty slot is drawn from too. It is the one filled
 *  button of the tab, and a quiet one in the sidebar beside View all. */
export function AddMenu({ day, owner, zone, quiet }: AddProps & { quiet?: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  const editor = useEditor(button)
  // The new-Todo form is a dialog over everything, and keeps its own words.
  const add = (entry: MenuEntryId) => editor.open((close) => <EntryEditor entry={entry} prefill={{ day }} owner={owner} zone={zone} sheet={false} onClose={close} />, { held: entry === "todo" })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button ref={button} type="button" aria-label="Add to the calendar" className={quiet ? "cal-bt cal-bt--soft cal-bt--icon" : "cal-bt cal-bt--main"}>
          <Plus size={quiet ? 16 : 14} aria-hidden />
          {!quiet && "Add"}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[296px]"><EntryItems place="plus" day={day} onPick={add} /></DropdownMenuContent>
    </DropdownMenu>
  )
}

const QUARTER = 15

/** Where Add begins on a phone: half an hour from the next quarter hour today, or from nine on another day. */
function offered(day: string, today: string, nowMinute: number): Slot {
  return clickSlot(day, day === today ? Math.ceil(nowMinute / QUARTER) * QUARTER : 9 * 60)
}

/** The day and the times, to be changed before what to make is chosen. */
function ChangeSlot({ slot, today, onChange }: { slot: Slot; today: string; onChange: (slot: Slot) => void }) {
  const [text, setText] = useState({ start: clock(slot.start), end: clock(slot.end) })
  const set = (patch: Partial<typeof text>) => {
    const next = { ...text, ...patch }
    setText(next)
    const [start, end] = [minuteOf(next.start), minuteOf(next.end)]
    if (start !== undefined && end !== undefined && end > start) onChange({ ...slot, start, end })
  }
  return (
    <div className="grid grid-cols-2 gap-2 px-2.5 pb-2" data-testid="change-slot">
      <div className="col-span-2"><DateField aria-label="Day" today={today} value={slot.day} onChange={(day) => onChange({ ...slot, day })} className="!h-11" /></div>
      <TimeField aria-label="Start" value={text.start} onChange={(start) => set({ start })} className="!h-11" />
      <TimeField aria-label="End" end after={text.start} value={text.end} onChange={(end) => set({ end })} className="!h-11" />
    </div>
  )
}

function AddSheet({ slot, today, setSlot, onPick, onClose }: { slot: Slot; today: string; setSlot: (slot: Slot) => void; onPick: (entry: MenuEntryId) => void; onClose: () => void }) {
  const [changing, setChanging] = useState(false)
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement="sheet-bottom" showCloseButton={false} className="cal !gap-1">
        <DialogTitle className="cal-sheet__h">
          <span className="min-w-0 flex-1">{slot.day === today ? "Today" : dayLong(slot.day)}, {clockRange(slot.start, slot.end)}</span>
          <button type="button" aria-expanded={changing} onClick={() => setChanging(!changing)} className="cal-bt cal-bt--soft cal-bt--44">{changing ? "Done" : "Change"}</button>
          <button type="button" aria-label="Close" onClick={onClose} className="cal-bt cal-bt--quiet cal-bt--44 cal-bt--icon"><X size={16} aria-hidden /></button>
        </DialogTitle>
        {changing && <ChangeSlot slot={slot} today={today} onChange={setSlot} />}
        <EntryList place="plus" day={slot.day} timed onPick={onPick} />
      </DialogContent>
    </Dialog>
  )
}

/** Add on a phone: a sheet headed with the time it would be made at. */
export function PhoneAdd({ day, owner, zone, calendarZone, onTodo }: AddProps & {
  calendarZone: string
  /** A Todo made from here is given the time it was made at, as one made on the grid is. */
  onTodo: (todoId: string, slot: Slot) => void
}) {
  const { today, now } = useToday()
  const [slot, setSlot] = useState<Slot | null>(null)
  const [adding, setAdding] = useState<{ entry: MenuEntryId; prefill: Prefill; slot: Slot; form: HeldForm } | null>(null)
  const pick = (entry: MenuEntryId) => {
    if (!slot) return
    const days = entry === "days-off" || entry === "repeat"
    setAdding({ entry, slot, form: { changed: false }, prefill: days ? { day: slot.day } : slotPrefill(slot, zone, calendarZone) })
    setSlot(null)
  }
  // What is typed into it is lost with the page, which the calendar asks about before it goes (leave-guard.tsx).
  const form = adding?.form
  useEffect(() => (form ? holdOutside(form) : undefined), [form])
  const placed = useRef(false)
  const open = () => { placed.current = false; setSlot(offered(day < today ? today : day, today, zoned(now, zone).minute)) }
  const made = (todoId: string) => {
    if (placed.current || !adding) return
    placed.current = true
    onTodo(todoId, adding.slot)
  }
  return (
    <>
      <button type="button" aria-label="Add to the calendar" aria-haspopup="dialog" onClick={open} className="cal-bt cal-bt--main cal-bt--44 cal-bt--icon"><Plus size={18} aria-hidden /></button>
      {slot && <AddSheet slot={slot} today={today} setSlot={setSlot} onPick={pick} onClose={() => setSlot(null)} />}
      {adding && <HeldFormProvider value={adding.form}><EntryEditor entry={adding.entry} prefill={adding.prefill} owner={owner} zone={adding.entry === "days-off" ? zone : calendarZone} sheet onClose={() => setAdding(null)} onTodo={made} /></HeldFormProvider>}
    </>
  )
}
