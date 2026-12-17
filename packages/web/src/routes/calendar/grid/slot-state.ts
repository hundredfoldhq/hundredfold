import { useCallback, useEffect, useRef, useState } from "react"
import { inAnOverlay } from "@/components/ui/popover"
import { isEditorOpen, useEditor, type EditorHandle } from "../editors/editor-host"
import type { DayModel } from "../model"
import type { Slot } from "./slot"

/** Whether somebody has put the focus on something else on the page since: it is theirs, and is not brought back. */
function focusIsTaken(): boolean {
  const at = document.activeElement
  return at !== null && at !== document.body && !inAnOverlay(at) && !at.matches("[data-cal-slot]")
}

/** The slot that is chosen, whether its menu is open, and the editor that a choice from the menu opened. */
export interface SlotState {
  slot: Slot | null
  setSlot: (slot: Slot | null) => void
  menuOpen: boolean
  setMenuOpen: (open: boolean) => void
  editor: EditorHandle
  /** The slot as it is drawn, which what is made on it opens beside. */
  markRef: React.RefObject<HTMLButtonElement | null>
  stopRef: React.RefObject<HTMLDivElement | null>
  /** The menu closed because something was chosen from it, so its slot stays drawn for the editor. */
  picked: React.RefObject<boolean>
  /** Whether the last pointer to touch the grid was a finger. */
  touched: React.RefObject<boolean>
  /** "Create another" in the new-Todo form can make several; the slot is for the first. */
  placed: React.RefObject<boolean>
  /** Focus put back by the grid itself shows no slot: the one it comes from was dropped, and a keyboard arriving shows one. */
  quiet: React.RefObject<boolean>
  /** Drops the slot, its menu, and the editor unless somebody has changed it. */
  dismiss: () => void
  /** Brings focus back to the grid's tab stop, without showing a slot. */
  refocus: () => void
  /** Draws the slot, and opens its menu. */
  open: (slot: Slot) => void
}

export function useSlotState(days: readonly DayModel[]): SlotState {
  const [slot, setSlot] = useState<Slot | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const markRef = useRef<HTMLButtonElement>(null)
  const editor = useEditor(markRef)
  const { release } = editor
  const stopRef = useRef<HTMLDivElement>(null)
  const picked = useRef(false)
  const touched = useRef(false)
  const placed = useRef(false)
  const quiet = useRef(false)
  const dismiss = useCallback(() => {
    setSlot(null)
    setMenuOpen(false)
    release()
  }, [release])
  const coming = useRef(0)
  const refocus = useCallback(() => {
    cancelAnimationFrame(coming.current)
    coming.current = requestAnimationFrame(() => {
      if (focusIsTaken() || isEditorOpen()) return
      quiet.current = true
      stopRef.current?.focus({ preventScroll: true })
      quiet.current = false
    })
  }, [])
  const open = useCallback((next: Slot) => {
    // A frame that comes late would take the focus from what is opened now, and so close it.
    cancelAnimationFrame(coming.current)
    picked.current = false
    setSlot(next)
    setMenuOpen(true)
  }, [])
  // A slot on a day that is no longer shown (stepped away from) is nobody's to keep.
  useEffect(() => {
    if (slot && !days.some((day) => day.day === slot.day)) dismiss()
  }, [days, slot, dismiss])
  return { slot, setSlot, menuOpen, setMenuOpen, editor, markRef, stopRef, picked, touched, placed, quiet, dismiss, refocus, open }
}
