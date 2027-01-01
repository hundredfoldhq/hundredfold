/* The phone's bottom sheet, as the Todo filters' is: the shared dialog, with a title and a 44px close of its own. */
import type { ReactNode } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { X } from "@/components/ui/icon"

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent placement="sheet-bottom" showCloseButton={false} className="mem-sheet">
        <div className="mem-sheet__h">
          <DialogTitle>{title}</DialogTitle>
          <button type="button" className="mem-sheet__x" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
        <div className="mem-sheet__body">{children}</div>
      </DialogContent>
    </Dialog>
  )
}
