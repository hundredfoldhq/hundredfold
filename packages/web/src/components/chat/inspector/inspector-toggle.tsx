import { useCallback, useState, type KeyboardEvent } from 'react'
import { Info, ListTree } from '@/components/ui/icon'
import { cn } from '@/lib/utils'
import { RAIL_WIDTH, TAB_LABEL } from './inspector-frame'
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
 * The inspector's rail: a slim strip at the chat's right edge that is always there, like the sidebar's on the left. Its
 * views (Context, and Sessions where the chat has that view) are one switch of icon tabs, drawn as the chat list's own
 * switch stood on end: a tab shows its view beside the chat, the other one switches, and pressing the one already shown
 * hides it, which leaves none selected. `working` pulses a dot on the rail, since the status it would show lives in the
 * view.
 */
export function InspectorRail({ active, onSelect, topInset, working = false, sessionsTab = false }: { active: InspectorTab | null; onSelect: (tab: InspectorTab) => void; topInset?: string; working?: boolean; sessionsTab?: boolean }) {
  const tabs: InspectorTab[] = sessionsTab ? ['context', 'sessions'] : ['context']
  return (
    <div
      data-inspector-rail
      data-pane-focus-preserving
      className={cn('flex shrink-0 flex-col items-center border-l border-[var(--separator)] bg-surface pt-1.5', RAIL_WIDTH)}
      style={topInset ? { paddingTop: `calc(${topInset} + 6px)` } : undefined}
    >
      <div
        role="tablist"
        aria-label="Inspector views"
        aria-orientation="vertical"
        onKeyDown={moveTabFocus}
        className="flex flex-col gap-0.5 rounded-full bg-[var(--fill-tertiary)] p-0.5"
      >
        {tabs.map((tab) => <RailTab key={tab} tab={tab} shown={active === tab} inTabOrder={tab === (active ?? tabs[0])} onSelect={onSelect} />)}
      </div>
      {working ? (
        <span role="img" aria-label="Working" title="Working" data-inspector-rail-working className="mt-2 size-1.5 rounded-full bg-[var(--system-orange)] animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" />
      ) : null}
    </div>
  )
}

/** The arrow keys, Home and End move between the tabs without showing one: Enter or Space does that, since showing a view can cover the chat. */
function moveTabFocus(event: KeyboardEvent<HTMLElement>) {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')]
  const at = tabs.indexOf(event.target as HTMLElement)
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: tabs.length - 1 }[event.key]
  if (at < 0 || to === undefined) return
  event.preventDefault()
  tabs[(to + tabs.length) % tabs.length].focus()
}

const TAB_ICON = { context: Info, sessions: ListTree } satisfies Record<InspectorTab, unknown>

function RailTab({ tab, shown, inTabOrder, onSelect }: { tab: InspectorTab; shown: boolean; inTabOrder: boolean; onSelect: (tab: InspectorTab) => void }) {
  const Icon = TAB_ICON[tab]
  const label = TAB_LABEL[tab]
  return (
    <button
      type="button"
      role="tab"
      aria-label={label}
      aria-selected={shown}
      tabIndex={inTabOrder ? 0 : -1}
      data-inspector-rail-tab={tab}
      title={shown ? `Hide ${label}` : `Show ${label}`}
      className={cn(
        'grid size-7 place-items-center rounded-full transition-all',
        shown ? 'bg-[var(--bg-secondary)] text-foreground shadow-[var(--shadow-subtle)]' : 'text-muted-foreground hover:text-foreground',
      )}
      onClick={() => onSelect(tab)}
    >
      <Icon aria-hidden className="size-[15px]" />
    </button>
  )
}
