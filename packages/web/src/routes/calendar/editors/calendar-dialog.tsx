import { cn } from "@/lib/utils"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

/** HeroUI's tint for a field on a raised surface: its own is the dialog's colour, so by night a field had no edge at all. */
const FIELDS = "[--field-background:var(--default)]"

/** On a phone every field and button is a thumb's size, the one that closes the sheet included. */
const TOUCH = [
  "max-[700px]:[&_input:not([type=radio])]:!h-11", "max-[700px]:[&_[data-slot=button]]:!min-h-11", "max-[700px]:[&_[data-slot=select-trigger]]:!min-h-11",
  // The corner X, which the dialog draws last.
  "max-[700px]:[&>div>button:last-child]:!size-11", "max-[700px]:[&>div>button:last-child]:!top-2.5", "max-[700px]:[&>div>button:last-child]:!right-2.5",
].join(" ")

/** The calendar's editors: a dialog on a desktop and a bottom sheet on a phone, over the one dialog primitive. */
export function CalendarDialog({ title, sheet, onClose, children }: {
  title: string
  sheet: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement={sheet ? "sheet-bottom" : "center"} className={cn(FIELDS, TOUCH)}>
        <DialogTitle className="text-[length:var(--text-headline)]">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">{label}</span>
      {children}
    </label>
  )
}

export function EditorError({ children }: { children: string | null }) {
  return children ? <p role="alert" className="text-[12.5px] text-[var(--system-red)]">{children}</p> : null
}
