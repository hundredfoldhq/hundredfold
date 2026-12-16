import { useCallback, useEffect, useRef, useState } from "react"
import type { MenuEntryId } from "../editors/menu-entries"
import type { DayModel } from "../model"
import type { Slot } from "./slot"

/** The slot that is chosen, whether its menu is open, and what a choice from the menu is making. */
export interface SlotState {
  slot: Slot | null
  setSlot: (slot: Slot | null) => void
  menuOpen: boolean
  setMenuOpen: (open: boolean) => void
  adding: { entry: MenuEntryId; slot: Slot } | null
  setAdding: (adding: { entry: MenuEntryId; slot: Slot } | null) => void
  stopRef: React.RefObject<HTMLDivElement | null>
  /** The menu closed because something was chosen from it, so its slot stays drawn for the editor. */
  picked: React.RefObject<boolean>
  /** Whether the last pointer to touch the grid was a finger. */
  touched: React.RefObject<boolean>
  /** "Create another" in the new-Todo form can make several; the slot is for the first. */
  placed: React.RefObject<boolean>
  /** Focus put back by the grid itself shows no slot: the one it comes from was dropped, and a keyboard arriving shows one. */
  quiet: React.RefObject<boolean>
  /** Drops the slot, its menu and whatever it was making. */
  dismiss: () => void
  /** Brings focus back to the grid's tab stop, without showing a slot. */
  refocus: () => void
  /** Draws the slot, and opens its menu. */
  open: (slot: Slot) => void
}

export function useSlotState(days: readonly DayModel[]): SlotState {
  const [slot, setSlot] = useState<Slot | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [adding, setAdding] = useState<SlotState["adding"]>(null)
  const stopRef = useRef<HTMLDivElement>(null)
  const picked = useRef(false)
  const touched = useRef(false)
  const placed = useRef(false)
  const quiet = useRef(false)
  const dismiss = useCallback(() => {
    setSlot(null)
    setMenuOpen(false)
    setAdding(null)
  }, [])
  const refocus = useCallback(() => void requestAnimationFrame(() => {
    quiet.current = true
    stopRef.current?.focus({ preventScroll: true })
    quiet.current = false
  }), [])
  const open = useCallback((next: Slot) => {
    picked.current = false
    setSlot(next)
    setMenuOpen(true)
  }, [])
  // A slot on a day that is no longer shown (stepped away from) is nobody's to keep.
  useEffect(() => {
    if (slot && !days.some((day) => day.day === slot.day)) dismiss()
  }, [days, slot, dismiss])
  return { slot, setSlot, menuOpen, setMenuOpen, adding, setAdding, stopRef, picked, touched, placed, quiet, dismiss, refocus, open }
}
