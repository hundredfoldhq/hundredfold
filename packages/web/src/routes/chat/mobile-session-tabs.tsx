import { useEffect, useRef } from 'react'
import { Pin, X } from '@/components/ui/icon'
import { CloseAllTabsButton } from '@/components/chat/close-all-tabs-button'
import { cn } from '@/lib/utils'
import { useScrollEdgeFade } from '@/hooks/use-scroll-edge-fade'
import { PaneTabFace } from './layout/pane-tab-face'
import type { PaneTabItem } from './layout/pane-tab-strip'
import { QUIET_TAB_STATUS, tabAccessibleName } from './layout/tab-status'
import './mobile-session-tabs.css'

/**
 * One tab of the phone's strip: the desktop strip's item (pane-tab-ops.ts paneTabItems), a chat's running,
 * failed, waiting, queued and unread state with it.
 */
export type MobileSessionTab = PaneTabItem

const CLOSE_CLASS = 'inline-flex size-11 shrink-0 items-center justify-center text-[var(--text-secondary)] transition-colors duration-[var(--duration-fast)] hover:text-[var(--text-primary)] active:bg-[var(--fill-secondary)]'

/**
 * The × in the front tab's cell: a touch target, hidden from assistive tech, because a tablist may hold nothing
 * but tabs (axe aria-required-children). The named close is the button after the list (NamedClose).
 */
function CloseButton({ tab, onClose }: { tab: MobileSessionTab; onClose: (tabId: string) => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      aria-label={`Close ${tab.title}`}
      data-mobile-session-tab-close={tab.id}
      onClick={() => onClose(tab.id)}
      className={CLOSE_CLASS}
    >
      <X size={12} aria-hidden />
    </button>
  )
}

/**
 * The front tab's close for a screen reader and the keyboard, after the list: read straight after the tabs, and out
 * of sight until the keyboard focuses it, when it shows at the strip's end as the same 44px square as the touch ×
 * (not-sr-only resets the size to auto, so the reveal sets it again).
 */
function NamedClose({ tab, onClose }: { tab: MobileSessionTab; onClose: (tabId: string) => void }) {
  return (
    <button
      type="button"
      aria-label={`Close ${tab.title}`}
      data-mobile-session-tab-close-named={tab.id}
      onClick={() => onClose(tab.id)}
      className={cn('sr-only focus-visible:not-sr-only focus-visible:size-11', CLOSE_CLASS)}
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
        aria-label={tabAccessibleName(tab.title, tab.state ?? QUIET_TAB_STATUS, { pinned: tab.pinned })}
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
      {active && !tab.pinned ? <CloseButton tab={tab} onClose={onClose} /> : null}
    </div>
  )
}

/** Keeps the tab in front in view. A title arriving widens its tab, which can push the focused one back out of
 *  view, so the labels are as much a trigger as the focus and the count. */
function useFrontInView(tabs: MobileSessionTab[], activeId: string | null) {
  const activeRef = useRef<HTMLDivElement | null>(null)
  const labels = tabs.map((tab) => tab.title).join('\u0000')
  useEffect(() => {
    const node = activeRef.current
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    }
  }, [activeId, tabs.length, labels])
  return activeRef
}

/**
 * The phone's strip: every tab the layout holds, of every kind, labelled as the desktop strip labels them and
 * scrolled sideways. Every target is 44px tall; the tab in front carries the close control (and a named one follows
 * the list) and is kept in view as the focus moves.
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
  const activeRef = useFrontInView(tabs, activeId)
  const listRef = useRef<HTMLDivElement>(null)
  useScrollEdgeFade(listRef)
  const front = tabs.find((tab) => tab.id === activeId)

  return (
    <nav data-mobile-session-tabs aria-label="Open tabs" className="flex min-w-0 flex-1 pr-1.5">
      <div
        ref={listRef}
        role="tablist"
        aria-orientation="horizontal"
        className="scroll-edge-fade flex min-w-0 flex-1 items-stretch gap-1 overflow-x-auto pl-1.5 overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
      {front && !front.pinned ? <NamedClose tab={front} onClose={onClose} /> : null}
      {onCloseAll ? <CloseAllTabsButton onClick={onCloseAll} compact /> : null}
    </nav>
  )
}
