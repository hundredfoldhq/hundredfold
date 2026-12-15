import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

/** The calendar's editors: a dialog on a desktop and a bottom sheet on a phone, over the one dialog primitive. */
export function CalendarDialog({ title, sheet, onClose, children }: {
  title: string
  sheet: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement={sheet ? "sheet-bottom" : "center"}>
        <DialogTitle className="text-[length:var(--text-headline)]">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-[12px] font-semibold text-[var(--text-secondary)]">
      {label}
      {children}
    </label>
  )
}

export function EditorError({ children }: { children: string | null }) {
  return children ? <p role="alert" className="text-[12.5px] text-[var(--system-red)]">{children}</p> : null
}
