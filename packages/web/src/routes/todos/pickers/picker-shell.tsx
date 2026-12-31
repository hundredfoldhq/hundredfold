import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Check } from "@/components/ui/icon"
import DialogPopup from "@/components/ui/dialog-popup"
import { fitPopover, type PopoverBox, type PopoverFit } from "./popover-fit"
import { inAnOverlay } from "@/components/ui/popover"
import { EscapesClipping, POPOVER_ESCAPE } from "./popover-escape"

/* Todos v2 slice 6 — the picker shells (design-doc §7.3, polish laws 1–4, 22).
 *
 * ONE picker-content component per property, rendered in TWO shells:
 *  - Desktop: a popover that SUPERIMPOSES its anchor row, NSMenu-style — the
 *    current value's option row sits exactly over the anchor, glyph column on
 *    glyph column (law 1: top −7px − currentIndex·36; left −6px against the
 *    row's −10px wash bleed; width 314 ≥ the anchor's washed width, law 2).
 *    Short on space below → flip upward, keeping the selected row over the
 *    anchor when the viewport allows (law 3).
 *  - Mobile: a bottom sheet rising from the edge (law 4 — sheets never
 *    superimpose): grabber, sheet title, 44px rows, safe-area padding,
 *    the overlay surface, top radius --radius-2xl. One sheet at a time.
 *
 * Surface: HeroUI's overlay and its shadow, which is the only edge (law 22);
 * the popover's corners are --radius-md. */

const ROW_H = 36

/** Whether a time or a date field of this picker has its list or its month open: that is over the picker, and is still part of it. */
const fieldOpen = (picker: HTMLElement | null): boolean =>
  picker?.querySelector('[data-slot="time-field"] [aria-expanded="true"], [data-slot="date-field"][aria-expanded="true"]') != null

/** Closes a picker, told when it was by Escape: what was typed in it and not set is then not wanted. */
export type PickerClose = (by?: "escape") => void

/** Popover keyboard contract (§7.3): ↑↓ moves among focusable option rows
 *  (disabled rows are focusable so screen readers hear the reason — skipped by
 *  Enter, which each row enforces via aria-disabled); Esc closes and returns
 *  focus to the anchor row. */
function usePickerKeyboard(containerRef: React.RefObject<HTMLElement | null>, onClose: PickerClose) {
  // Esc is heard on the document, in capture, rather than on the picker: the
  // sheet shell takes no focus of its own, so on the phone the key never enters
  // the picker's subtree and a container listener never fires. Capture also puts
  // the picker ahead of whatever surface it was opened from, so the innermost
  // thing on screen is the one Escape closes.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A field's own list or month closes first. One elsewhere on the page has nothing to do with this.
      if (event.key !== "Escape" || fieldOpen(containerRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      onClose("escape")
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [containerRef, onClose])

  usePickerArrows(containerRef)
}

/** ↑↓ move among a container's option rows (`data-picker-row`). Exported for a surface that is not one of these shells but
 *  holds the same rows (the composer's Schedule popover, which the app's popover draws). */
export function usePickerArrows(containerRef: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
      // A text field in the picker owns its arrows (the time row steps with them). This listener is native, on the container, so it
      // runs before any React handler on the field and cannot be stopped by one: the field is left out here instead.
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      // So do the days of a month.
      if (event.target instanceof HTMLElement && event.target.dataset.day) return
      const rows = [...container.querySelectorAll<HTMLElement>("[data-picker-row]")]
      if (rows.length === 0) return
      event.preventDefault()
      const index = rows.indexOf(document.activeElement as HTMLElement)
      const next = event.key === "ArrowDown"
        ? rows[Math.min(rows.length - 1, index + 1)] ?? rows[0]
        : rows[Math.max(0, index - 1)] ?? rows[rows.length - 1]
      next.focus()
    }
    container.addEventListener("keydown", onKey)
    return () => container.removeEventListener("keydown", onKey)
  }, [containerRef])
}

function useDismissOutside(containerRef: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const container = containerRef.current
      if (!container || container.contains(event.target as Node)) return
      // A notice lies over the picker, often saying why it refused: dismissing it leaves the picker open.
      if (event.target instanceof Element && event.target.closest("[data-notices]")) return
      // A field's own list or month is drawn on a layer of its own, and is still this picker.
      if (!(fieldOpen(container) && inAnOverlay(event.target as Node))) onClose()
    }
    // Capture phase so a click that also toggles the anchor row still closes.
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => document.removeEventListener("pointerdown", onPointerDown, true)
  }, [containerRef, onClose])
}

/** The part of the window a popover under `el` can be drawn in: the window, narrowed by every ancestor that clips. */
function clippingBox(el: HTMLElement): PopoverBox {
  const box = { top: 0, right: window.innerWidth, bottom: window.innerHeight }
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node)
    const rect = node.getBoundingClientRect()
    if (overflowX !== "visible") box.right = Math.min(box.right, rect.right)
    if (overflowY !== "visible") {
      box.top = Math.max(box.top, rect.top)
      box.bottom = Math.min(box.bottom, rect.bottom)
    }
  }
  return box
}

/** Where the popover is drawn, from its height at first and again whenever its content outgrows the tallest it has been: a list that
 *  arrives after the picker opened, or a row that typing adds, would otherwise be squeezed into the room its first height left.
 *  It does not follow content that shrinks, so a filtered list does not move the box being typed in. */
function usePopoverFit(popover: React.RefObject<HTMLElement | null>, content: React.RefObject<HTMLElement | null>): PopoverFit {
  const [fit, setFit] = useState<PopoverFit>({ shift: 0, shiftLeft: 0 })
  useLayoutEffect(() => {
    const el = popover.current
    if (!el || !content.current) return
    let drawn: PopoverFit = { shift: 0, shiftLeft: 0 }
    let tallest = 0
    const refit = () => {
      const rect = el.getBoundingClientRect()
      const height = Math.max(rect.height, el.scrollHeight)
      if (rect.height === 0 || height <= tallest) return // no height: unmeasured layout (jsdom), which keeps the law's offsets
      tallest = height
      const top = rect.top - drawn.shift
      // A scroll area the popover is carried out of does not clip it, so only what is around that one does.
      drawn = fitPopover({ top, bottom: top + height, right: rect.right + drawn.shiftLeft }, clippingBox(el.closest<HTMLElement>(`[${POPOVER_ESCAPE}]`) ?? el))
      setFit(drawn)
    }
    refit()
    const observer = new ResizeObserver(refit)
    observer.observe(content.current)
    return () => observer.disconnect()
  }, [popover, content])
  return fit
}

export function PickerPopover({
  onClose,
  currentIndex = 0,
  autoFocusFirst = true,
  children,
  testId,
  label,
  role = "menu",
}: {
  onClose: PickerClose
  /** `dialog` for a picker that holds more than option rows (the calendar's days, a time field): a menu may hold only items. */
  role?: "menu" | "dialog"
  /** Index of the current value's option row — the one that superimposes the
   *  anchor (law 1). Search-led pickers pass 0: the shell's top aligns over
   *  the anchor instead. */
  currentIndex?: number
  autoFocusFirst?: boolean
  children: React.ReactNode
  testId?: string
  label: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const fit = usePopoverFit(ref, content)
  usePickerKeyboard(ref, onClose)
  useDismissOutside(ref, onClose)

  useEffect(() => {
    if (!autoFocusFirst) return
    const rows = ref.current?.querySelectorAll<HTMLElement>("[data-picker-row]")
    const target = rows?.[Math.min(currentIndex, (rows?.length ?? 1) - 1)] ?? rows?.[0]
    target?.focus()
  }, [autoFocusFirst, currentIndex])

  return (
    <EscapesClipping>
      <div
        ref={ref}
        role={role}
        aria-label={label}
        data-testid={testId}
        className="absolute z-30 w-[314px] cursor-default overflow-y-auto rounded-[var(--radius-md)] bg-overlay p-1.5 shadow-overlay"
        style={{ top: -7 - currentIndex * ROW_H + fit.shift, left: -6 - fit.shiftLeft, maxHeight: fit.maxHeight }}
      >
        <div ref={content}>{children}</div>
      </div>
    </EscapesClipping>
  )
}

export function PickerSheet({
  title,
  onClose,
  children,
  testId,
}: {
  title: string
  onClose: PickerClose
  children: React.ReactNode
  testId?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  usePickerKeyboard(ref, onClose)
  // A sheet that opens under a finger (a long press on a button at the screen's edge) puts its own controls where that finger
  // lifts. The release is not a tap on them: a press-generated click (detail > 0) counts only after a press began inside the sheet.
  // A keyboard or assistive click carries no detail and is never held back.
  const pressBegan = useRef(false)
  // A modal of its own, so one opened from inside a dialog or another sheet nests in it: the sheet below goes
  // inert behind this one and keeps its place when this closes. Above the app's other phone sheets (z-100): a
  // picker opened from inside one is the sheet you are answering, so it has to be the one on top.
  return (
    <DialogPopup
      open
      onOpenChange={(next) => { if (!next) onClose() }}
      ref={ref}
      motion="sheet"
      overlayClassName="z-[120]"
      aria-label={title}
      data-testid={testId}
      onPointerDownCapture={() => { pressBegan.current = true }}
      onClickCapture={(event) => {
        if (event.detail === 0) return
        if (pressBegan.current) { pressBegan.current = false; return }
        event.preventDefault()
        event.stopPropagation()
      }}
      className="absolute inset-x-0 bottom-0 max-h-[80vh] overflow-y-auto rounded-t-[var(--radius-2xl)] bg-overlay p-3 shadow-overlay pb-[max(12px,env(safe-area-inset-bottom))]"
    >
      <div className="flex justify-center pb-1.5 pt-0.5">
        <span aria-hidden className="h-[5px] w-9 rounded-full bg-[var(--fill-primary)]" />
      </div>
      <div className="px-2.5 pb-2 text-[15px] font-semibold text-[var(--text-primary)]">{title}</div>
      {children}
    </DialogPopup>
  )
}

/** The third shell (the search workbench): the same option rows, opened in flow
 *  under the anchor rather than over it. A panel that scrolls its own body clips
 *  an absolutely positioned menu, and a sheet portalled to the body loses its
 *  focus to the modal it was opened inside — a disclosure in flow has neither
 *  problem, at any width. */
export function PickerInline({
  label,
  onClose,
  autoFocusFirst = true,
  children,
  testId,
}: {
  label: string
  onClose: () => void
  autoFocusFirst?: boolean
  children: React.ReactNode
  testId?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  usePickerKeyboard(ref, onClose)
  useDismissOutside(ref, onClose)

  // Not keyed on mount: the status picker opens on a "Checking sub-tasks…" note
  // and grows its rows when the close gate's read lands, so the first row to
  // exist is the one that takes focus, whenever it arrives.
  const focused = useRef(false)
  useEffect(() => {
    if (!autoFocusFirst || focused.current) return
    const row = ref.current?.querySelector<HTMLElement>("[data-picker-row]")
    if (!row) return
    row.focus()
    focused.current = true
  })

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-testid={testId}
      className="mt-1.5 rounded-[12px] p-1.5"
      style={{ background: "var(--fill-tertiary)" }}
    >
      {children}
    </div>
  )
}

/** One option row (36px desktop / 44px in sheets via min-h override). */
export function PickerRow({
  glyph,
  label,
  sub,
  checked,
  disabled,
  reason,
  onSelect,
  testId,
  trailing,
  sheet,
  role = "menuitem",
}: {
  glyph?: React.ReactNode
  label: React.ReactNode
  /** Inline second line (the gated reason lives here at 11px). */
  sub?: React.ReactNode
  checked?: boolean
  disabled?: boolean
  reason?: string
  onSelect?: (event: React.MouseEvent) => void
  testId?: string
  trailing?: React.ReactNode
  sheet?: boolean
  /** `button` for a row that is not inside a menu (the quick times in a popover or sheet, a label). It says whether it is checked. */
  role?: "menuitem" | "button"
}) {
  return (
    <button
      type="button"
      role={role}
      data-picker-row
      data-testid={testId}
      aria-pressed={role === "button" ? checked : undefined}
      aria-disabled={disabled || undefined}
      aria-description={disabled && reason ? reason : undefined}
      onClick={(event) => {
        if (disabled) return
        onSelect?.(event)
      }}
      className={`flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[5px] text-left text-[13.5px] font-medium text-[var(--text-primary)] outline-none focus-visible:bg-[var(--fill-tertiary)] ${
        sheet ? "min-h-11" : "min-h-9"
      } ${disabled ? "cursor-default opacity-50" : "hover:bg-[var(--fill-tertiary)]"}`}
    >
      {glyph}
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate">{label}</span>
        {(sub ?? (disabled && reason)) && (
          <span className="text-[11px] font-normal text-[var(--text-quaternary)]">{sub ?? reason}</span>
        )}
      </span>
      {checked && <Check size={13} aria-hidden className="ml-auto flex-none text-[var(--accent)]" />}
      {!checked && trailing && <span className="ml-auto flex-none">{trailing}</span>}
    </button>
  )
}

/** The quiet footnote line that can close a menu (§7.3). */
export function PickerNote({ children }: { children: React.ReactNode }) {
  return <div className="px-2.5 pb-1 pt-[7px] text-[10.5px] leading-snug text-[var(--text-quaternary)]">{children}</div>
}
