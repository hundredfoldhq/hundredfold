import { useEffect, useRef } from 'react'
import { Pin, X } from '@/components/ui/icon'
import { CloseAllTabsButton } from '@/components/chat/close-all-tabs-button'
import { StatusDot } from '@/components/chat/session-signals'
import { cn } from '@/lib/utils'
import { PaneTabFace } from './layout/pane-tab-face'
import type { PaneTabItem } from './layout/pane-tab-strip'
import './mobile-session-tabs.css'

/** One tab of the phone's strip: the desktop strip's item (pane-tab-ops.ts paneTabItems), plus its updated mark. */
export interface MobileSessionTab extends PaneTabItem {
  /** A chat that received something while another tab was in front. */
  moved: boolean
}

function CloseButton({ tab, onClose }: { tab: MobileSessionTab; onClose: (tabId: string) => void }) {
  return (
    <button
      type="button"
      aria-label={`Close ${tab.title}`}
      data-mobile-session-tab-close={tab.id}
      onClick={() => onClose(tab.id)}
      className="inline-flex size-11 shrink-0 items-center justify-center text-[var(--text-secondary)] transition-colors duration-[var(--duration-fast)] hover:text-[var(--text-primary)] active:bg-[var(--fill-secondary)]"
    >
      <X size={12} aria-hidden />
    </button>
  )
}

/** The focused tab leaves room on its right for the close control, which a pinned tab has none of. */
function tabInk(tab: MobileSessionTab, active: boolean): string {
  if (!active) return 'pr-2.5 text-[var(--text-secondary)]'
  return `${tab.pinned ? 'pr-2.5' : 'pr-0.5'} text-[var(--text-primary)]`
}

/** A tab behind whose chat moved since it was last in front. */
function MovedDot({ title }: { title: string }) {
  return <StatusDot color="var(--text-secondary)" title={`${title} updated`} data-mobile-session-tab-moved="" className="pointer-events-none absolute right-1.5 top-2.5 size-1.5" />
}

function TabCell({
  tab,
  active,
  cellRef,
  onSelect,
  onClose,
}: {
  tab: MobileSessionTab
  active: boolean
  cellRef?: (node: HTMLDivElement | null) => void
  onSelect: (tabId: string) => void
  onClose: (tabId: string) => void
}) {
  return (
    <div
      ref={cellRef}
      role="presentation"
      data-mobile-session-tab-cell={tab.id}
      className={cn(
        'group/pane-tab relative flex h-11 shrink-0 items-center rounded-lg transition-colors duration-[var(--duration-fast)]',
        active ? 'bg-[var(--fill-secondary)]' : 'bg-transparent',
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={tab.title}
        title={tab.filePath ?? tab.title}
        data-mobile-session-tab={tab.id}
        data-mobile-session-tab-kind={tab.kind ?? 'chat'}
        data-mobile-session-tab-active={active ? 'true' : 'false'}
        onClick={() => onSelect(tab.id)}
        className={cn(
          'flex h-11 min-w-11 max-w-[9.5rem] items-center gap-1 pl-2.5 text-left text-[length:var(--text-footnote)]',
          tabInk(tab, active),
        )}
      >
        <PaneTabFace tab={tab} active={active} compact />
        {tab.pinned ? <Pin size={10} aria-label="Pinned" data-mobile-session-tab-pinned="" className="shrink-0 opacity-60" /> : null}
      </button>
      {tab.moved && !active ? <MovedDot title={tab.title} /> : null}
      {active && !tab.pinned ? <CloseButton tab={tab} onClose={onClose} /> : null}
    </div>
  )
}

/**
 * The phone's strip: every tab the layout holds, of every kind, labelled as the desktop strip labels them and
 * scrolled sideways. Every target is 44px tall; the tab in front carries the close control and is kept in view as
 * the focus moves.
 */
export function MobileSessionTabs({
  tabs,
  activeId,
  onSelect,
  onClose,
  onCloseAll,
}: {
  tabs: MobileSessionTab[]
  activeId: string | null
  onSelect: (tabId: string) => void
  onClose: (tabId: string) => void
  onCloseAll?: () => void
}) {
  const activeRef = useRef<HTMLDivElement | null>(null)

  // A title arriving widens its tab, which can push the focused one back out of
  // view, so the labels are as much a trigger as the focus and the count.
  const labels = tabs.map((tab) => tab.title).join('\u0000')
  useEffect(() => {
    const node = activeRef.current
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    }
  }, [activeId, tabs.length, labels])

  return (
    <nav data-mobile-session-tabs aria-label="Open tabs" className="flex min-w-0 flex-1">
      <div
        role="tablist"
        aria-orientation="horizontal"
        className="flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeId
          return (
            <TabCell
              key={tab.id}
              tab={tab}
              active={active}
              cellRef={active ? (node) => { activeRef.current = node } : undefined}
              onSelect={onSelect}
              onClose={onClose}
            />
          )
        })}
      </div>
      {onCloseAll ? <CloseAllTabsButton onClick={onCloseAll} compact /> : null}
    </nav>
  )
}
