import { cloneElement, useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export interface AnchoredProps {
  /** A phone shows a bottom sheet; a desktop a popover beside the trigger. */
  sheet: boolean
  label: string
  side?: "right" | "left" | "bottom"
  trigger: React.ReactElement<{ onClick?: React.MouseEventHandler }>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: (close: () => void) => React.ReactNode
}

/** A button and what it opens, over the one popover and the one dialog. */
export function Anchored({ sheet, label, side = "right", trigger, open: given, onOpenChange, children }: AnchoredProps) {
  const [own, setOwn] = useState(false)
  const open = given ?? own
  const set = onOpenChange ?? setOwn
  const close = () => set(false)
  if (sheet) {
    return (
      <>
        {cloneElement(trigger, { onClick: () => set(true) })}
        <Dialog open={open} onOpenChange={set}>
          <DialogContent placement="sheet-bottom" showCloseButton={false} className="cal !gap-3">
            <DialogTitle className="sr-only">{label}</DialogTitle>
            {children(close)}
          </DialogContent>
        </Dialog>
      </>
    )
  }
  return (
    <Popover open={open} onOpenChange={set}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side={side} aria-label={label} className="max-h-[min(76vh,640px)] w-[340px] max-w-[calc(100vw-24px)] overflow-y-auto p-4">
        {children(close)}
      </PopoverContent>
    </Popover>
  )
}
