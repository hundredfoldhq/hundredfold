import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { AnchoredPopover } from "@/components/ui/popover"
import { X } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import "../calendar.css"

/** HeroUI's tint for a field on a raised surface: its own is the dialog's colour, so by night a field had no edge at all. */
const FIELDS = "[--field-background:var(--default)]"

/** On a phone every field and button is a thumb's size. */
const TOUCH = [
  "max-[700px]:[&_input:not([type=radio])]:!h-11", "max-[700px]:[&_[data-slot=button]]:!min-h-11", "max-[700px]:[&_[data-slot=select-trigger]]:!min-h-11",
  "max-[700px]:[&_[data-slot=date-field]]:!h-11", "max-[700px]:[&_[data-slot=time-field]]:!h-11",
].join(" ")

/** What an editor is about: the card, the slot or the button it was opened from. It opens beside that, over a live page. */
const EditorAnchor = createContext<React.RefObject<Element | null> | null>(null)
export const EditorAnchorProvider = EditorAnchor.Provider

interface DialogProps {
  title: string
  sheet: boolean
  onClose: () => void
  children: React.ReactNode
}

/** Beside its anchor. Once something in it has been changed a press elsewhere leaves it open: only Escape, its × and Cancel close it. */
function Beside({ title, anchor, onClose, children }: Omit<DialogProps, "sheet"> & { anchor: React.RefObject<Element | null> }) {
  const touched = useRef(false)
  const holds = useCallback(() => touched.current, [])
  const touch = () => { touched.current = true }
  // Into the first field, as a dialog does: on the panel itself what is typed would go to the page behind, and take the focus with it.
  const fields = useRef<HTMLDivElement>(null)
  useEffect(() => { fields.current?.querySelector<HTMLElement>("input:not(:disabled), textarea, select, button:not(:disabled)")?.focus({ preventScroll: true }) }, [])
  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} holds={holds} aria-label={title} className={cn("max-h-[min(80vh,720px)] w-[348px] max-w-[calc(100vw-24px)] overflow-y-auto p-4", FIELDS)}>
      <div className="cal cal-pop" onInput={touch} onChange={touch}>
        <header className="cal-pop__h">
          <h2>{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="cal-bt cal-bt--quiet cal-bt--sm cal-bt--icon"><X size={14} aria-hidden /></button>
        </header>
        <div ref={fields} className="contents">{children}</div>
      </div>
    </AnchoredPopover>
  )
}

/** The calendar's editors: beside what they are about on a desktop, a bottom sheet on a phone, and a dialog where there is nothing to be beside. */
export function CalendarDialog({ title, sheet, onClose, children }: DialogProps) {
  const anchor = useContext(EditorAnchor)
  // Decided as it opens: what it is about may go while it is open (a repeat deleted from its own editor).
  const [beside] = useState(() => !sheet && Boolean(anchor?.current?.isConnected))
  if (beside && anchor) return <Beside title={title} anchor={anchor} onClose={onClose}>{children}</Beside>
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement={sheet ? "sheet-bottom" : "center"} className={cn("cal", FIELDS, TOUCH)}>
        <DialogTitle className="text-[16px]">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] font-medium text-[var(--text-secondary)]">{label}</span>
      {children}
    </label>
  )
}

export function EditorError({ children }: { children: string | null }) {
  return children ? <p role="alert" className="cal-err">{children}</p> : null
}
