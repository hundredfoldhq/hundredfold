import { forwardRef } from "react"
import { ChevronDown } from "@/components/ui/icon"

/* The rail's shared row vocabulary, lifted out of props-rail.tsx when that file
 * reached the 300-line limit. Rows are flat at rest; interactive rows wash on
 * hover and grow a trailing chevron (design-doc §7.3), and keep the wash while
 * their picker is open. */

/** A rail group's heading, with room for a word about the group at its far end. */
export function RailKicker({ children, later, aside }: { children: React.ReactNode; later?: boolean; aside?: React.ReactNode }) {
  return (
    <div className={`mb-1 flex items-center justify-between gap-2 text-[length:var(--text-footnote)] font-semibold text-[var(--text-tertiary)] ${later ? "mt-6 border-t border-[var(--separator)] pt-4" : ""}`}>
      {children}
      {aside}
    </div>
  )
}

/** One rail row. Interactive rows are buttons (tabbable, Enter/Space opens);
 *  read-only rows render without the hover affordance (§7.3). The open state
 *  keeps the wash + chevron while a picker superimposes the row. An interactive
 *  row takes a menu trigger's props (`asChild`) onto its button. A `cell` is a
 *  row that shares its line with another: it keeps inside its own column, and
 *  its chevron sits in the corner so the value has the whole width. */
export const RailRow = forwardRef<HTMLButtonElement, {
  children: React.ReactNode
  quiet?: boolean
  onOpen?: () => void
  open?: boolean
  testId?: string
  label?: string
  cell?: boolean
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "type" | "onClick">>(function RailRow({ children, quiet, onOpen, open, testId, label, cell, ...trigger }, ref) {
  const base = `relative ${cell ? "min-w-0" : "-mx-2"} flex min-h-[34px] items-center gap-2 rounded-[var(--radius-sm)] px-2 text-[length:var(--text-subheadline)] font-medium`
  const ink = quiet ? "text-[var(--text-secondary)]" : "text-[var(--text-primary)]"
  if (!onOpen) {
    return (
      <div data-testid={testId} className={`${base} ${ink} cursor-default`}>
        {children}
      </div>
    )
  }
  return (
    <button
      {...trigger}
      ref={ref}
      type="button"
      data-testid={testId}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open || false}
      onClick={onOpen}
      className={`${base} ${ink} focus-outline group/rail ${cell ? "w-full" : "w-[calc(100%+20px)]"} text-left outline-none hover:bg-[var(--fill-quaternary)] ${
        open ? "bg-[var(--fill-quaternary)]" : ""
      }`}
    >
      {children}
      <ChevronDown
        size={11}
        aria-hidden
        className={`${cell ? "absolute right-1.5 top-2" : "ml-auto"} flex-none text-[var(--text-quaternary)] transition-opacity duration-120 ${
          open ? "opacity-100" : "opacity-0 group-hover/rail:opacity-100"
        }`}
      />
    </button>
  )
})

/** Rail priority bars: always rendered (unlike cards), emphasis by level. */
export function RailPriorityBars({ priority }: { priority: number }) {
  const strong = priority >= 3
  const low = priority <= 1
  const color = strong ? "var(--text-secondary)" : "var(--text-tertiary)"
  return (
    <span aria-hidden className="relative top-[-0.5px] flex w-4 flex-none items-end gap-[1.5px]" style={{ height: 10 }}>
      {[4, 7, 10].map((h, i) => (
        <i key={h} className="block w-[2.5px] rounded-[1px]" style={{ height: h, background: color, opacity: low && i > 0 ? 0.35 : 1 }} />
      ))}
    </span>
  )
}

/** A department's prefix in the rail's icon column. It grows with its text instead of sitting in a fixed box, so the row's own gap always separates it from the name. */
export function DepartmentPrefix({ prefix, minWidth = "min-w-4", testId = "rail-department-prefix" }: { prefix: string | undefined; minWidth?: string; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={`inline-block ${minWidth} flex-none text-center text-[10px] font-normal text-[var(--text-quaternary)]`}
      style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}
    >
      {prefix ?? "—"}
    </span>
  )
}
