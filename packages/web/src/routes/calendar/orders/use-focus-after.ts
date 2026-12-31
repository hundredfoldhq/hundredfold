import { useEffect, useState } from "react"

/**
 * Where the focus goes once the rows have changed: the first control of the row for `row` (`data-order-row`), or else what
 * `fallback` names, which is the control that adds one.
 */
export function useFocusAfter(container: React.RefObject<HTMLElement | null>, fallback: string) {
  const [wanted, setWanted] = useState<{ row: string | null } | null>(null)
  useEffect(() => {
    if (!wanted) return
    // A tick on, as a picker that is closing hands the focus back to where it was opened from.
    const timer = window.setTimeout(() => {
      const row = wanted.row === null ? null : container.current?.querySelector(`[data-order-row="${CSS.escape(wanted.row)}"] button`)
      const target = row ?? container.current?.querySelector(fallback)
      ;(target as HTMLElement | null)?.focus()
      setWanted(null)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [wanted, container, fallback])
  return (row: string | null) => setWanted({ row })
}
