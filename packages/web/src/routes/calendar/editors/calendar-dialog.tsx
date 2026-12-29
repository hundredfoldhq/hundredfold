import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { AnchoredPopover } from "@/components/ui/popover"
import { X } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import "../calendar.css"
import { InlineMessage } from "@/components/ui/inline-message"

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

/** What is told of an editor to whoever decides how long it lives (editor-host.tsx). */
export interface HeldForm {
  /** What is in it would be lost. */
  changed: boolean
  /** Puts the focus in it. */
  focus?: () => void
}
export const HeldFormContext = createContext<HeldForm | null>(null)
export const HeldFormProvider = HeldFormContext.Provider

interface DialogProps {
  title: string
  sheet: boolean
  onClose: () => void
  /** Its form is not as it was opened: however it was changed, by typing or by choosing. */
  changed?: boolean
  children: React.ReactNode
}

/** Whether the form is changed, for what asks outside a render: a press elsewhere, or the days under it going. */
export function useHeld(changed: boolean): () => boolean {
  const [own] = useState<HeldForm>(() => ({ changed: false }))
  const form = useContext(HeldFormContext) ?? own
  useLayoutEffect(() => { form.changed = changed }, [form, changed])
  return useCallback(() => form.changed, [form])
}

/** Beside its anchor. Once something in it has been changed a press elsewhere leaves it open: only Escape, its × and Cancel close it. */
function Beside({ title, anchor, onClose, holds, children }: Omit<DialogProps, "sheet" | "changed"> & { anchor: React.RefObject<Element | null>; holds: () => boolean }) {
  // Into the first field, as a dialog does: on the panel itself what is typed would go to the page behind, and take the focus with it.
  const fields = useRef<HTMLDivElement>(null)
  const form = useContext(HeldFormContext)
  useEffect(() => {
    const focus = () => fields.current?.querySelector<HTMLElement>("input:not(:disabled), textarea, select, button:not(:disabled)")?.focus({ preventScroll: true })
    focus()
    if (form) form.focus = focus
  }, [form])
  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} holds={holds} aria-label={title} className={cn("max-h-[inherit] w-[348px] max-w-[calc(100vw-24px)] overflow-y-auto p-4", FIELDS)}>
      <div className="cal cal-pop">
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
export function CalendarDialog({ title, sheet, onClose, changed = false, children }: DialogProps) {
  const holds = useHeld(changed)
  const anchor = useContext(EditorAnchor)
  // Decided as it opens: what it is about may go while it is open (a repeat deleted from its own editor).
  const [beside] = useState(() => !sheet && Boolean(anchor?.current?.isConnected))
  if (beside && anchor) return <Beside title={title} anchor={anchor} onClose={onClose} holds={holds}>{children}</Beside>
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement={sheet ? "sheet-bottom" : "center"} className={cn("cal", FIELDS, TOUCH)}>
        <DialogTitle className="text-[16px]">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

/** The buttons of an editor's form, which stay in view however long it is. */
export const EditorFoot = ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={cn("cal-form__f", className)}>{children}</div>

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] font-medium text-[var(--text-secondary)]">{label}</span>
      {children}
    </label>
  )
}

export function EditorError({ children }: { children: string | null }) {
  return children ? <InlineMessage level="warning" role="alert" className="leading-[17px] text-[12.5px]">{children}</InlineMessage> : null
}
