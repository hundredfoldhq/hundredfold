import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ChevronRight, PanelRightOpen } from '@/components/ui/icon'
import { cn } from '@/lib/utils'
import { takeInspectorReveal, type InspectorSection, type InspectorTab, type useInspectorReveal } from './inspector-store'

/**
 * What a chat's context inspector and a console's are drawn with: the frame (beside the pane, over a narrow one,
 * or in the phone's sheet), its collapsible sections and their rows. One frame, so a console tab's context
 * sidebar opens, folds and narrows exactly as a chat's does.
 */

/** `column` beside the pane; `overlay` over a narrow pane's right side; `sheet` in a phone's sheet. */
export type InspectorLayout = 'column' | 'overlay' | 'sheet'

/** The rail at the pane's right edge, and the overlay that opens against it: the two widths go together (10 = 2.5rem). */
export const RAIL_WIDTH = 'w-10'
const OVERLAY_BESIDE_RAIL = 'right-10 w-[min(320px,calc(100%-2.5rem))]'

export const INSPECTOR_LABEL = 'text-[var(--text-tertiary)]'
const VALUE = 'min-w-0 text-[var(--text-secondary)]'

export interface InspectorTabsProps {
  active: InspectorTab
  /** A press on a tab: the caller shows it, or hides the inspector when it is the one already shown. */
  onSelect: (tab: InspectorTab) => void
}

export const TAB_LABEL: Record<InspectorTab, string> = { context: 'Context', sessions: 'Sessions' }

/** The inspector's views, side by side, in the phone's sheet (which has no rail). The tab shown is pressed again to close the sheet. */
function InspectorTabs({ active, onSelect }: InspectorTabsProps) {
  return (
    <div role="tablist" aria-label="Inspector views" className="flex min-w-0 items-center gap-1">
      {(Object.keys(TAB_LABEL) as InspectorTab[]).map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          aria-selected={active === tab}
          data-inspector-tab={tab}
          title={active === tab ? `Hide ${TAB_LABEL[tab]}` : `Show ${TAB_LABEL[tab]}`}
          onClick={() => onSelect(tab)}
          className={cn(
            'min-h-9 rounded-[var(--radius-md)] px-2.5 text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] transition-colors md:min-h-8',
            active === tab ? 'bg-[var(--fill-secondary)] text-[var(--text-primary)]' : 'text-[var(--text-tertiary)] hover:bg-[var(--fill-tertiary)] hover:text-[var(--text-secondary)]',
          )}
        >
          {TAB_LABEL[tab]}
        </button>
      ))}
    </div>
  )
}

export function InspectorFrame({ layout, onClose, topInset, title = 'Context', tabs, children }: {
  layout: InspectorLayout
  onClose: () => void
  /** Space kept clear at the top for a header floating over the pane. */
  topInset?: string
  /** The view shown, named in the header beside the pane; the rail's icons choose it. */
  title?: string
  /** In the phone's sheet, which has no rail, the views are tabs. */
  tabs?: InspectorTabsProps
  children: ReactNode
}) {
  return (
    <aside
      aria-label={`${title} inspector`}
      data-chat-inspector={layout}
      data-pane-focus-preserving
      className={cn(
        'flex min-h-0 flex-col text-[length:var(--text-footnote)]',
        layout === 'column' && 'w-[288px] shrink-0 border-l border-[var(--separator)] bg-surface',
        layout === 'overlay' && cn('absolute inset-y-0 z-[8] bg-overlay shadow-overlay', OVERLAY_BESIDE_RAIL),
        // In the sheet the box draws the surface; the inspector fills what is left under its title and scrolls (D19).
        layout === 'sheet' && 'w-full flex-1',
      )}
      style={topInset ? { paddingTop: topInset } : undefined}
    >
      {layout !== 'sheet' && (
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--separator)] pl-4 pr-1.5">
          <h2 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{title}</h2>
          <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={`Hide ${title}`} title={`Hide ${title}`} onClick={onClose}>
            <PanelRightOpen aria-hidden />
          </Button>
        </header>
      )}
      {layout === 'sheet' && tabs ? <div className="shrink-0 px-2 pb-1"><InspectorTabs {...tabs} /></div> : null}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 pt-1">{children}</div>
    </aside>
  )
}

export type InspectorReveal = ReturnType<typeof useInspectorReveal>

interface SectionProps {
  id: InspectorSection
  title: string
  icon: ReactNode
  count?: number
  /** A short reading on the header's right, ahead of the chevron (the context window's percentage). */
  summary?: ReactNode
  defaultOpen?: boolean
  sessionId: string
  reveal: InspectorReveal
  children: ReactNode
}

/** A collapsible section. A reveal naming it opens it and scrolls it into view, once. */
export function InspectorSectionBlock({ id, title, icon, count, summary, defaultOpen = false, sessionId, reveal, children }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId()
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!reveal || reveal.section !== id) return
    setOpen(true)
    ref.current?.scrollIntoView?.({ block: 'nearest' })
    takeInspectorReveal(sessionId, reveal.seq)
  }, [reveal, id, sessionId])
  return (
    <section ref={ref} aria-label={title} data-inspector-section={id} className="border-b border-[var(--separator)] last:border-b-0">
      {/* The row's own padding keeps its rounded highlight off the dividers above and below. */}
      <h3 className="m-0 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((was) => !was)}
          className="flex min-h-11 w-full items-center gap-2 rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] md:min-h-9 [&_svg]:size-4 [&_svg]:shrink-0"
        >
          <span className="text-[var(--text-tertiary)]">{icon}</span>
          <span className="flex-1">{title}</span>
          {summary}
          {count !== undefined && count > 0 && <span className={cn(INSPECTOR_LABEL, 'tabular-nums font-[var(--weight-regular)]')}>{count}</span>}
          <ChevronRight aria-hidden className={cn('text-[var(--text-tertiary)] transition-transform', open && 'rotate-90')} />
        </button>
      </h3>
      {open && <div id={bodyId} className="px-2 pb-3 pt-0.5">{children}</div>}
    </section>
  )
}

/** A term and its value on one line, the value to the right. */
export function InspectorRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      <dt className={INSPECTOR_LABEL}>{label}</dt>
      <dd className={cn(VALUE, 'm-0 flex min-w-0 justify-end')}>{children}</dd>
    </div>
  )
}

/** A term over its value, for a value that wants the section's full width (a path, a command, a chooser). */
export function InspectorStackedRow({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="flex flex-col gap-0.5 py-1">
      <dt className={INSPECTOR_LABEL}>{label}</dt>
      <dd className={cn(VALUE, 'm-0 flex min-w-0', className)}>{children}</dd>
    </div>
  )
}
