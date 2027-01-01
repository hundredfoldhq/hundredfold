import type { ReactNode } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { PopoverContent } from '@/components/ui/popover'
import { useCanHoldTab } from '@/lib/tab-layout-width'
import { cn } from '@/lib/utils'

/**
 * What the engine and model picker is drawn in, inside the caller's `Popover`.
 *
 * Wide layout: a popover over the trigger, no taller than the room React Aria finds for it (the surface around it
 * carries that `max-height` and clips, so the dialog inherits it and scrolls).
 *
 * Phone layout: a sheet from the bottom edge. A popover cannot stay on screen there: it is placed against the page,
 * which the on-screen keyboard does not shrink, and it knows nothing of the home indicator. The sheet's scrim is the
 * visible viewport, so the sheet stands on the keyboard, pads itself above the indicator and scrolls its body.
 */
export function PickerSurface({ label, open, onClose, side, align, collisionPadding, className, children }: {
  /** Names the surface; the sheet shows it as its title. */
  label: string
  open: boolean
  onClose: () => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  collisionPadding?: number
  /** The popover's width, padding and corners; the sheet has its own. */
  className: string
  children: ReactNode
}) {
  const phone = !useCanHoldTab()
  if (!phone) {
    return (
      <PopoverContent aria-label={label} side={side} align={align} sideOffset={8} collisionPadding={collisionPadding} className={cn('max-h-[inherit] overflow-y-auto', className)}>
        {children}
      </PopoverContent>
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        placement="sheet-bottom"
        // The placement's 85dvh does not shrink for the keyboard, which would put the sheet's top above the screen.
        className="max-h-[min(85dvh,calc(var(--visual-viewport-height,100dvh)-max(var(--safe-top),12px)))] gap-0 overflow-hidden px-2"
        // The first control is the search field, and focusing it would bring the keyboard up over the list. With a
        // mouse the field asks for focus itself.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <DialogTitle className="shrink-0 px-3.5 pt-1 pb-3 pr-10 text-[length:var(--text-headline)]">{label}</DialogTitle>
        {/* The picker's dividers reach 6px past their rows: the padding holds them, or the body scrolls sideways. The
            field's 16px floor keeps iOS from zooming on a phone held sideways, where the global rule no longer reaches. */}
        <div data-picker-sheet-body className="min-h-0 overflow-y-auto overscroll-contain px-1.5 [&_[role=option]]:min-h-11 [&_button]:min-h-11 [&_input]:min-h-11 [&_input]:text-[length:max(1rem,var(--text-body))]">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  )
}
