import { useState } from "react"
import { Check, ChevronDown, X } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { preloadFilterPanels } from "./filter-panels-lazy"

/* The board's filter row (mock board.html .filters): quiet chips left, a ⋯ for the rest, compact search right. A chip opens
 * a popover with its panel; a SET chip turns accent (the mock's .chip.set) and says what is set. */

/** The accent tick a menu row wears when it is the current choice. */
export function MenuCheck({ on }: { on: boolean }) {
  return <Check size={14} className={`ml-auto ${on ? "text-[var(--accent)]" : "opacity-0"}`} aria-hidden />
}

const CHIP_CLASS = "focus-outline flex h-[30px] flex-none items-center gap-1.5 rounded-[15px] px-3 text-[13px] font-medium outline-none transition-colors"
const CHIP_REST = "bg-[var(--fill-tertiary)] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]"
const CHIP_SET = "bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]"

/** A chip that opens a panel. `text` is what a set chip reads, `name` what a screen reader hears for it (the field, is /
 *  is not, how many); both fall back to the field's label when nothing is set. The panel gets a way to close the popover, and
 *  focus returns to the chip when it closes. */
export function FilterChip({ label, set, text, name, testId, children }: {
  label: string
  set: boolean
  text?: string
  name?: string
  testId: string
  children: (close: () => void) => React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={set && name ? name : label}
          data-testid={testId}
          onPointerEnter={preloadFilterPanels}
          onFocus={preloadFilterPanels}
          className={`${CHIP_CLASS} max-w-[min(18rem,100%)] ${set ? CHIP_SET : CHIP_REST}`}
        >
          <span className="min-w-0 truncate" title={set ? text : undefined}>{set && text ? text : label}</span>
          <ChevronDown size={10} className={`flex-none ${set ? "opacity-70" : "text-[var(--text-quaternary)]"}`} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={`${label} filter`} align="start" sideOffset={6} className="flex max-h-[min(480px,calc(100vh-96px))] w-[min(320px,calc(100vw-16px))] flex-col rounded-[var(--radius-xl)]">
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  )
}

export function BoardActiveChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${label}`}
      onClick={onRemove}
      className={`${CHIP_CLASS} ${CHIP_SET} hover:bg-[var(--fill-secondary)]`}
    >
      {label}
      <X size={11} aria-hidden />
    </button>
  )
}
