import { useCallback, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Info, ListTree } from '@/components/ui/icon'
import { cn } from '@/lib/utils'
import { RAIL_WIDTH } from './inspector-frame'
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

/**
 * The inspector's rail: a slim strip at the chat's right edge that is always there, like the sidebar's on the left. It
 * has an icon for each view the chat can show (Context, and Sessions where the chat has that view); an icon shows its
 * view beside the chat, and pressing the one already shown hides it. `menu`, the chat's actions, sits above them. `working` pulses a dot on the rail, since the
 * status it would show lives in the view.
 */
export function InspectorRail({ active, onSelect, topInset, working = false, sessionsTab = false, menu }: { active: InspectorTab | null; onSelect: (tab: InspectorTab) => void; topInset?: string; working?: boolean; sessionsTab?: boolean; menu?: ReactNode }) {
  return (
    <div
      data-inspector-rail
      data-pane-focus-preserving
      role="toolbar"
      aria-label="Inspector views"
      aria-orientation="vertical"
      className={cn('flex shrink-0 flex-col items-center gap-0.5 border-l border-[var(--separator)] bg-surface pt-1.5', RAIL_WIDTH)}
      style={topInset ? { paddingTop: `calc(${topInset} + 6px)` } : undefined}
    >
      {menu}
      <RailButton tab="context" label="Context" active={active} onSelect={onSelect}><Info aria-hidden /></RailButton>
      {sessionsTab ? <RailButton tab="sessions" label="Sessions" active={active} onSelect={onSelect}><ListTree aria-hidden /></RailButton> : null}
      {working ? (
        <span role="img" aria-label="Working" title="Working" data-inspector-rail-working className="mt-1.5 size-1.5 rounded-full bg-[var(--system-orange)] animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" />
      ) : null}
    </div>
  )
}

function RailButton({ tab, label, active, onSelect, children }: { tab: InspectorTab; label: string; active: InspectorTab | null; onSelect: (tab: InspectorTab) => void; children: ReactNode }) {
  const shown = active === tab
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      aria-pressed={shown}
      data-inspector-rail-button={tab}
      title={shown ? `Hide ${label}` : `Show ${label}`}
      className={shown ? 'bg-[var(--fill-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)]'}
      onClick={() => onSelect(tab)}
    >
      {children}
    </Button>
  )
}
