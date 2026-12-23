import * as React from "react"
import { CheckIcon, Minus } from "@/components/ui/icon"

import { cn } from "@/lib/utils"

type CheckboxProps = Omit<React.ComponentProps<"input">, "type" | "size">

/**
 * A native checkbox drawn by the app instead of the platform: `appearance-none` hands the box to our tokens, so a
 * webview whose form controls ignore `accent-color` (the Linux desktop app's) draws the same box as the browser. The
 * input stays the control (role, name, `checked`, `disabled`, keyboard, form submission); the mark is a sibling the
 * checked state reveals. A box set `indeterminate` (a "some of the group" choice) shows a dash instead. Put it inside a `<label>` that names it. The ring is the shared keyboard focus ring. In forced colors (high contrast) the checked box takes the system
 * highlight colours, as the author's fill is dropped there and the mark would otherwise vanish.
 */
function Checkbox({ className, ...props }: CheckboxProps) {
  return (
    <span data-slot="checkbox" className={cn("relative inline-flex size-4 flex-none", className)}>
      <input
        type="checkbox"
        {...props}
        className="focus-outline peer m-0 size-4 cursor-[inherit] appearance-none rounded-[4px] border-[1.5px] border-[var(--text-tertiary)] bg-transparent transition-colors checked:border-[var(--accent)] checked:bg-[var(--accent)] indeterminate:border-[var(--accent)] indeterminate:bg-[var(--accent)] hover:border-[var(--text-secondary)] checked:hover:border-[var(--accent-hover)] checked:hover:bg-[var(--accent-hover)] indeterminate:hover:border-[var(--accent-hover)] indeterminate:hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50 forced-colors:checked:border-[Highlight] forced-colors:checked:bg-[Highlight] forced-colors:checked:hover:border-[Highlight] forced-colors:checked:hover:bg-[Highlight] forced-colors:indeterminate:border-[Highlight] forced-colors:indeterminate:bg-[Highlight] forced-colors:indeterminate:hover:border-[Highlight] forced-colors:indeterminate:hover:bg-[Highlight]"
      />
      <CheckIcon
        aria-hidden
        className="pointer-events-none absolute inset-0 m-auto size-3.5 stroke-current text-[var(--accent-contrast)] [stroke-width:14] opacity-0 peer-[:checked:not(:indeterminate)]:opacity-100 peer-disabled:peer-[:checked:not(:indeterminate)]:opacity-50 forced-colors:text-[HighlightText]"
      />
      <Minus
        aria-hidden
        className="pointer-events-none absolute inset-0 m-auto size-3.5 stroke-current text-[var(--accent-contrast)] [stroke-width:14] opacity-0 peer-indeterminate:opacity-100 peer-disabled:peer-indeterminate:opacity-50 forced-colors:text-[HighlightText]"
      />
    </span>
  )
}

export { Checkbox }
