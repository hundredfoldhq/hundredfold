import { useRef } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { EditorAnchorProvider } from "../editors/calendar-dialog"
import { EntryEditor, EntryItems, EntryList } from "../editors/entry-editor"
import type { MenuEntryId } from "../editors/menu-entries"
import type { DayModel } from "../model"
import { clockRange, DAY_MIN, zoned } from "../time"
import type { DragSpec, DropTarget } from "./drag"
import { firstSlot, slotPrefill, slotWords } from "./slot"
import { slotKey } from "./slot-keys"
import { pressOnColumn, tapOnColumn } from "./slot-pointer"
import { useSlotState, type SlotState } from "./slot-state"

export interface SlotApi {
  slot: SlotState["slot"]
  /** The menu (a bottom sheet on a phone) is open for the slot. */
  menuOpen: boolean
  sheet: boolean
  stopRef: React.RefObject<HTMLDivElement | null>
  /** The slot as it is drawn, which what is made on it opens beside. */
  markRef: React.RefObject<HTMLButtonElement | null>
  press: (event: React.PointerEvent<HTMLElement>, day: string) => void
  tap: (event: React.MouseEvent<HTMLElement>, day: string) => void
  setMenuOpen: (open: boolean) => void
  pick: (entry: MenuEntryId) => void
  dismiss: () => void
}

export interface SlotInput {
  days: DayModel[]
  /** Reader's zone, in which the grid is drawn. */
  zone: string
  /** The zone the calendar keeps its hours in, which the editors read a time in. */
  calendarZone: string
  now: number
  owner: string | undefined
  sheet: boolean
  /** A slot's Todo is placed as a drop from Unscheduled is: the one path that pins a block and suggests its estimate. */
  onDrop: (spec: DragSpec, target: DropTarget) => void
  /** Nothing can be made yet: the calendar's own zone is not known until it has been read. */
  off?: boolean
}

/** What a choice made at a slot opens, with the slot's time in it; a Todo made there is given its block. */
function SlotEditor({ state, input }: { state: SlotState; input: SlotInput }) {
  const { adding } = state
  if (!adding) return null
  const { zone, calendarZone, owner, sheet, onDrop } = input
  const length = adding.slot.end - adding.slot.start
  const days = adding.entry === "days-off"
  const placeTodo = (todoId: string) => {
    if (state.placed.current) return
    state.placed.current = true
    onDrop({ kind: "place", id: todoId, todoId, title: "", length, grab: 0 }, { day: adding.slot.day, minute: adding.slot.start, length })
  }
  return (
    <EntryEditor
      entry={adding.entry}
      prefill={days ? { day: adding.slot.day } : slotPrefill(adding.slot, zone, calendarZone)}
      owner={owner}
      zone={days ? zone : calendarZone}
      sheet={sheet}
      onClose={() => { state.dismiss(); state.refocus() }}
      onTodo={placeTodo}
    />
  )
}

/** The grid's empty time as one tab stop: a keyboard arriving shows a slot, and the arrows, Enter and Escape work on it. */
function SlotStop({ state, input }: { state: SlotState; input: SlotInput }) {
  const { slot } = state
  const { days, now, zone } = input
  const label = slot
    ? `Slot ${slotWords(slot)}. Up and down move it, shift with them changes its length, left and right change the day, Enter opens the menu, Escape drops it.`
    : "Empty time. An arrow key picks a slot."
  return (
    <div
      ref={state.stopRef}
      tabIndex={0}
      role="application"
      aria-roledescription="time slot picker"
      data-testid="slot-stop"
      aria-label={label}
      onKeyDown={(event) => slotKey(state, days, now, zone, event)}
      // A keyboard arriving here is shown where it is: the first slot of today, or of the first day shown.
      onFocus={() => { if (!slot && !state.quiet.current) state.setSlot(firstSlot(days, zoned(now, zone).minute)) }}
      onBlur={(event) => { if (!state.menuOpen && !state.adding && !event.relatedTarget) state.setSlot(null) }}
      className="sr-only"
    >
      {slot && <span role="status">{slotWords(slot)}</span>}
    </div>
  )
}

/**
 * Everything about choosing an empty stretch of the grid. A click, a drag, the keyboard and a tap all end in the same
 * thing: a `Slot` drawn on its day, a menu headed with its day and times, and what the menu opens made at that time.
 */
export function useSlots(input: SlotInput): { api: SlotApi; stop: React.ReactNode; editor: React.ReactNode } {
  const state = useSlotState(input.days)
  const markRef = useRef<HTMLButtonElement>(null)
  const { sheet, off } = input
  const pick = (entry: MenuEntryId) => {
    state.picked.current = true
    state.placed.current = false
    if (state.slot) state.setAdding({ entry, slot: state.slot })
  }
  const setMenuOpen = (next: boolean) => {
    state.setMenuOpen(next)
    // Closing by choosing something keeps the slot drawn while its editor is open; closing any other way makes nothing.
    if (!next && !state.picked.current) {
      state.dismiss()
      state.refocus()
    }
  }
  return {
    api: {
      slot: state.slot, menuOpen: state.menuOpen, sheet, stopRef: state.stopRef, markRef, setMenuOpen, pick, dismiss: state.dismiss,
      press: (event, day) => { if (!off) pressOnColumn(state, sheet, event, day) },
      tap: (event, day) => { if (!off) tapOnColumn(state, sheet, event, day) },
    },
    stop: off ? null : <SlotStop state={state} input={input} />,
    editor: <EditorAnchorProvider value={markRef}><SlotEditor state={state} input={input} /></EditorAnchorProvider>,
  }
}

/** The slot, drawn on its day. On a desktop it is also what the menu opens from, and so a button that opens it again. */
export function SlotMark({ api, day }: { api: SlotApi; day: string }) {
  const { slot } = api
  if (!slot || slot.day !== day) return null
  const words = slotWords(slot)
  const style = { top: `${(slot.start / DAY_MIN) * 100}%`, height: `${((slot.end - slot.start) / DAY_MIN) * 100}%` }
  const mark = (
    <button
      ref={api.markRef}
      type="button"
      data-cal-slot=""
      data-testid="slot-mark"
      aria-label={`Slot ${words}. Open the menu`}
      className="cal-ghost text-left"
      style={style}
      tabIndex={-1}
      onClick={api.sheet ? () => api.setMenuOpen(true) : undefined}
    >
      {clockRange(slot.start, slot.end)}
    </button>
  )
  if (api.sheet) {
    return (
      <>
        {mark}
        <Dialog open={api.menuOpen} onOpenChange={api.setMenuOpen}>
          <DialogContent placement="sheet-bottom" showCloseButton={false}>
            <DialogTitle className="text-[14px]">{words}</DialogTitle>
            <EntryList place="slot" day={slot.day} onPick={(entry) => { api.pick(entry); api.setMenuOpen(false) }} />
          </DialogContent>
        </Dialog>
      </>
    )
  }
  return (
    <DropdownMenu open={api.menuOpen} onOpenChange={api.setMenuOpen}>
      <DropdownMenuTrigger asChild>{mark}</DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" data-testid="slot-menu" className="w-[296px]">
        <DropdownMenuLabel>{words}</DropdownMenuLabel>
        <EntryItems place="slot" day={slot.day} onPick={api.pick} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
