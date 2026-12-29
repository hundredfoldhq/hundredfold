import { usePendingAsk } from "@/lib/ask"
import { useCommandDispatcher } from "@/lib/commands/dispatcher"
import { useSearchOverlay } from "./search-overlay-context"

/**
 * Mounts the app's one keyboard dispatcher and draws the hint a pending chord shows. Rendered once, by
 * the app shell, inside the search overlay's provider.
 */
export function CommandDispatcher() {
  const { isOpen, closeSearch } = useSearchOverlay()
  // A question stops the shortcuts, as the browser's own did: its yes must act on what was showing when it was asked.
  const asking = usePendingAsk() !== null
  const hint = useCommandDispatcher({ palette: { isOpen, close: closeSearch }, isModalOpen: asking })
  if (!hint) return null
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="chord-hint"
      className="pointer-events-none fixed bottom-4 left-1/2 z-[60] -translate-x-1/2 rounded-[var(--radius-lg)] bg-overlay px-3 py-1.5 text-caption1 text-muted-foreground shadow-overlay animate-fade-in"
    >
      {hint}
    </div>
  )
}
