import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ListTree, PanelRightOpen } from '@/components/ui/icon'
import type { InspectorTab } from './inspector-store'

/** Under this pane width the inspector is a toggle that opens over the chat, not a column beside it (plan D11). */
export const INSPECTOR_MIN_PANE_WIDTH = 640

const measured = (width: number): number | null => (width > 0 ? Math.round(width) : null)

/**
 * The pane's own width, measured, since a pane in a split is narrow on a wide screen. Null until measured, and
 * while the pane has no width at all (not laid out, or hidden), so neither reads as narrow. A callback ref, so the
 * observer follows the element when it is replaced.
 */
export function usePaneWidth(): [(node: HTMLElement | null) => void, number | null] {
  const [width, setWidth] = useState<number | null>(null)
  const [observer] = useState(() => (typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1]
    if (entry) setWidth(measured(entry.contentRect.width))
  })))
  const ref = useCallback((node: HTMLElement | null) => {
    if (!observer) return
    observer.disconnect()
    if (!node) return
    setWidth(measured(node.getBoundingClientRect().width))
    observer.observe(node)
  }, [observer])
  return [ref, width]
}

/** The folded inspector: a slim strip at the chat's right edge with a button for each view it can show (Context, and Sessions where the chat has that tab). `working` pulses a dot on it, since the status it would show is folded away with it. */
export function InspectorToggle({ onOpen, topInset, working = false, sessionsTab = false }: { onOpen: (tab: InspectorTab) => void; topInset?: string; working?: boolean; sessionsTab?: boolean }) {
  return (
    <div
      data-inspector-toggle
      data-pane-focus-preserving
      className="flex w-10 shrink-0 flex-col items-center border-l border-[var(--separator)] bg-surface pt-1.5"
      style={topInset ? { paddingTop: `calc(${topInset} + 6px)` } : undefined}
    >
      <Button variant="ghost" size="icon-sm" aria-label="Show the context inspector" title="Show the context inspector" onClick={() => onOpen('context')}>
        <PanelRightOpen aria-hidden />
      </Button>
      {sessionsTab ? (
        <Button variant="ghost" size="icon-sm" className="mt-0.5" aria-label="Show the sessions" title="Show the sessions" onClick={() => onOpen('sessions')}>
          <ListTree aria-hidden />
        </Button>
      ) : null}
      {working ? (
        <span role="img" aria-label="Working" title="Working" data-inspector-toggle-working className="mt-1.5 size-1.5 rounded-full bg-[var(--system-orange)] animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" />
      ) : null}
    </div>
  )
}
