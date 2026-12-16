import { useCallback, useEffect, useRef, useState } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { EntryEditor, EntryItems, EntryList } from "../editors/entry-editor"
import type { MenuEntryId } from "../editors/menu-entries"
import type { DayModel } from "../model"
import { DAY_MIN, zoned } from "../time"
import { cn } from "@/lib/utils"
import { clickSlot, dragSlot, firstSlot, moveSlot, resizeSlot, shiftSlotDay, slotPrefill, slotWords, SLOT_STEP, type Slot } from "./slot"
import type { DragSpec, DropTarget } from "./drag"

/** How far a press travels before it is a drag and not a click. */
const LIFT_PX = 5

export interface SlotApi {
  slot: Slot | null
  /** The menu (a bottom sheet on a phone) is open for the slot. */
  menuOpen: boolean
  sheet: boolean
  stopRef: React.RefObject<HTMLDivElement | null>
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
}

/** Whether a press or a click is on the column itself: React sends an event from a popover or a sheet rendered in a portal up through
 *  the card that opened it, and those are nobody's to start a slot with. */
const onColumn = (event: React.SyntheticEvent<HTMLElement>): boolean => event.currentTarget.contains(event.target as Node)

/** A pointer slot is cut short by Escape, and a press on anything the grid draws on top (a card, hatching to select) is not for it. */
const OWN = "[data-cal-item],[data-cal-slot]"

/**
 * Everything about choosing an empty stretch of the grid. A click, a drag, the keyboard and a tap all end in the same
 * thing: a `Slot` drawn on its day, a menu headed with its day and times, and what the menu opens made at that time.
 */
export function useSlots({ days, zone, calendarZone, now, owner, sheet, onDrop }: SlotInput): { api: SlotApi; stop: React.ReactNode; editor: React.ReactNode } {
  const [slot, setSlot] = useState<Slot | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [adding, setAdding] = useState<{ entry: MenuEntryId; slot: Slot } | null>(null)
  const stopRef = useRef<HTMLDivElement>(null)
  const picked = useRef(false)
  const touched = useRef(false)
  /** "Create another" in the new-Todo form can make several; the slot is for the first. */
  const placed = useRef(false)
  const live = useRef({ days, now })
  live.current = { days, now }

  /** Focus put back by the grid itself shows no slot: the one it comes from was dropped, and a keyboard arriving shows one. */
  const quiet = useRef(false)
  const refocus = useCallback(() => requestAnimationFrame(() => {
    quiet.current = true
    stopRef.current?.focus({ preventScroll: true })
    quiet.current = false
  }), [])
  const dismiss = useCallback(() => {
    setSlot(null)
    setMenuOpen(false)
    setAdding(null)
  }, [])

  // A slot on a day that is no longer shown (stepped away) is nobody's to keep.
  useEffect(() => {
    if (slot && !days.some((day) => day.day === slot.day)) dismiss()
  }, [days, slot, dismiss])

  const open = (next: Slot) => {
    picked.current = false
    setSlot(next)
    setMenuOpen(true)
  }

  const press = (event: React.PointerEvent<HTMLElement>, day: string) => {
    touched.current = event.pointerType === "touch"
    // A phone's sheet is for a tap; a pointer drag there would catch the scroll.
    if (event.button !== 0 || event.pointerType === "touch" || sheet) return
    // A press that lands while the menu is open closes it, and is not also the start of another slot.
    if (!onColumn(event) || menuOpen || (event.target as HTMLElement).closest(OWN)) return
    const column = event.currentTarget
    const minuteAt = (y: number) => {
      const { top, height } = column.getBoundingClientRect()
      return Math.min(DAY_MIN - 1, Math.max(0, ((y - top) / Math.max(1, height)) * DAY_MIN))
    }
    const startX = event.clientX
    const startY = event.clientY
    const from = minuteAt(startY)
    let dragging = false
    let lastY = startY
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      window.removeEventListener("keydown", onKey)
      if (!commit) return setSlot(null)
      open(dragging ? dragSlot(day, from, minuteAt(lastY)) : clickSlot(day, from))
    }
    const onMove = (pointer: PointerEvent) => {
      lastY = pointer.clientY
      if (!dragging && Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < LIFT_PX) return
      dragging = true
      pointer.preventDefault()
      setMenuOpen(false)
      setSlot(dragSlot(day, from, minuteAt(lastY)))
    }
    const onUp = (pointer: PointerEvent) => {
      lastY = pointer.clientY
      finish(true)
    }
    const onCancel = () => finish(false)
    const onKey = (pressed: KeyboardEvent) => {
      if (pressed.key === "Escape") finish(false)
    }
    window.addEventListener("pointermove", onMove, { passive: false })
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    window.addEventListener("keydown", onKey)
  }

  const tap = (event: React.MouseEvent<HTMLElement>, day: string) => {
    if (!onColumn(event) || !(sheet || touched.current) || menuOpen || (event.target as HTMLElement).closest(OWN)) return
    // A scroll makes no click, so a tap is all that gets here.
    const { top, height } = event.currentTarget.getBoundingClientRect()
    open(clickSlot(day, ((event.clientY - top) / Math.max(1, height)) * DAY_MIN))
  }

  const pick = (entry: MenuEntryId) => {
    picked.current = true
    placed.current = false
    if (slot) setAdding({ entry, slot })
  }

  const onMenuOpenChange = (next: boolean) => {
    setMenuOpen(next)
    // Closing by choosing something keeps the slot drawn while its editor is open; closing any other way makes nothing.
    if (!next && !picked.current) {
      dismiss()
      refocus()
    }
  }

  const editor = adding ? (
    <EntryEditor
      entry={adding.entry}
      prefill={adding.entry === "days-off" ? { day: adding.slot.day } : slotPrefill(adding.slot, zone, calendarZone)}
      owner={owner}
      zone={adding.entry === "days-off" ? zone : calendarZone}
      sheet={sheet}
      onClose={() => { dismiss(); refocus() }}
      onTodo={(todoId) => {
        if (placed.current) return
        placed.current = true
        onDrop(
        { kind: "place", id: todoId, todoId, title: "", length: adding.slot.end - adding.slot.start, grab: 0 },
          { day: adding.slot.day, minute: adding.slot.start, length: adding.slot.end - adding.slot.start },
        )
      }}
    />
  ) : null

  const keyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const { key, shiftKey } = event
    if (menuOpen || adding) return
    if (key === "Escape") {
      if (slot) { event.preventDefault(); setSlot(null) }
      return
    }
    if (key === "Enter" && slot) {
      event.preventDefault()
      picked.current = false
      setMenuOpen(true)
      return
    }
    const arrows: Record<string, [number, number]> = { ArrowUp: [-SLOT_STEP, 0], ArrowDown: [SLOT_STEP, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    const arrow = arrows[key]
    if (!arrow) return
    event.preventDefault()
    const current = slot ?? firstSlot(live.current.days, zoned(live.current.now, zone).minute)
    if (!current) return
    if (!slot) return setSlot(current)
    if (arrow[1] !== 0) return setSlot(shiftSlotDay(current, arrow[1], live.current.days.map((day) => day.day)))
    setSlot(shiftKey ? resizeSlot(current, arrow[0]) : moveSlot(current, arrow[0]))
  }

  const stop = (
    <div
      ref={stopRef}
      tabIndex={0}
      role="application"
      aria-roledescription="time slot picker"
      data-testid="slot-stop"
      aria-label={slot ? `Slot ${slotWords(slot)}. Up and down move it, shift with them changes its length, left and right change the day, Enter opens the menu, Escape drops it.` : "Empty time. An arrow key picks a slot."}
      onKeyDown={keyboard}
      onFocus={(event) => {
        // A keyboard arriving here is shown where it is: the first slot of today, or of the first day shown.
        if (!slot && !quiet.current) setSlot(firstSlot(live.current.days, zoned(live.current.now, zone).minute))
      }}
      onBlur={(event) => {
        if (menuOpen || adding || event.relatedTarget) return
        setSlot(null)
      }}
      className="sr-only"
    >
      {slot && <span role="status">{slotWords(slot)}</span>}
    </div>
  )

  return {
    api: { slot, menuOpen, sheet, stopRef, press, tap, setMenuOpen: onMenuOpenChange, pick, dismiss },
    stop,
    editor,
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
      type="button"
      data-cal-slot=""
      data-testid="slot-mark"
      aria-label={`Slot ${words}. Open the menu`}
      className={cn("absolute inset-x-0.5 z-10 rounded-[var(--radius-sm)] border-2 border-[var(--accent)] bg-[var(--accent-soft)] outline-none")}
      style={style}
      tabIndex={-1}
      onClick={api.sheet ? () => api.setMenuOpen(true) : undefined}
    />
  )
  if (api.sheet) {
    return (
      <>
        {mark}
        <Dialog open={api.menuOpen} onOpenChange={api.setMenuOpen}>
          <DialogContent placement="sheet-bottom" showCloseButton={false}>
            <DialogTitle className="text-[15px]">{words}</DialogTitle>
            <EntryList place="slot" onPick={(entry) => { api.pick(entry); api.setMenuOpen(false) }} />
          </DialogContent>
        </Dialog>
      </>
    )
  }
  return (
    <DropdownMenu open={api.menuOpen} onOpenChange={api.setMenuOpen}>
      <DropdownMenuTrigger asChild>{mark}</DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" data-testid="slot-menu">
        <DropdownMenuLabel>{words}</DropdownMenuLabel>
        <EntryItems place="slot" onPick={api.pick} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
