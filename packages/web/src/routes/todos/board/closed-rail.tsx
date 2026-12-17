import type { ReactNode } from "react"
import { Check, ChevronRight } from "@/components/ui/icon"
import type { WorkItemCompactWire } from "@/lib/api"

/* Todos v2 slice 6 — the folded Closed rail (design-doc §2.1). Done and
 * Cancelled never occupy full columns at rest: one 44px vertical strip labeled
 * `Closed · N`, expanding on click into one closed-items column: a single
 *  header and count over one newest-closed-first list of done and cancelled
 *  cards (cancelled ones marked on the card), with show-more paging. Cards
 *  inside drag only to To do — reopening. */

export function ClosedRail({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <button
      type="button"
      data-testid="board-closed-rail"
      data-board-rail=""
      data-board-snap=""
      aria-label={`Closed, ${count} items — expand`}
      onClick={onExpand}
      className="focus-outline flex min-h-[220px] w-11 flex-none cursor-pointer flex-col items-center gap-2.5 rounded-[var(--radius-lg)] bg-[var(--fill-quaternary)] px-0 pb-3.5 pt-2 transition-colors hover:bg-[var(--fill-tertiary)] max-[700px]:snap-start"
    >
      <Check size={13} aria-hidden className="text-[var(--system-green)]" />
      <span className="text-[12px] font-semibold tracking-[.02em] text-[var(--text-tertiary)]" style={{ writingMode: "vertical-rl" }}>
        Closed
      </span>
      <span className="text-[11px] tabular-nums text-[var(--text-quaternary)]" style={{ writingMode: "vertical-rl" }}>
        {count}
      </span>
    </button>
  )
}

export interface ClosedColumnListProps {
  children: ReactNode
  hasMore: boolean
  loadMore: () => void
  loadingMore: boolean
}

/** The expanded closed column's one list: done and cancelled cards together, newest-closed first. A cancelled card
 *  says so on its own state circle; there is no sub-header repeating the column's meaning. */
export function ClosedColumnList({ children, hasMore, loadMore, loadingMore }: ClosedColumnListProps) {
  return (
    <div data-testid="board-closed-list" className="flex flex-col gap-2">
      {children}
      {hasMore && (
        <button
          type="button"
          onClick={loadMore}
          disabled={loadingMore}
          className="min-h-9 rounded-[var(--radius-lg)] bg-[var(--fill-quaternary)] px-[13px] text-left text-[12px] font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--fill-tertiary)] hover:text-[var(--text-secondary)]"
        >
          {loadingMore ? "Loading…" : "Show more"}
        </button>
      )}
    </div>
  )
}

/** Merges the per-status lists (each already newest-closed first from the gateway) into one, keeping each list's own
 *  order and taking the newer head each step. The compact row carries no close time, so the two lists are weighed by
 *  `updatedAt`, which a close stamps; a card with an optimistic move is the newest closed, so it leads. */
export function mergeClosedItems(
  lists: WorkItemCompactWire[][],
  fresh: (item: WorkItemCompactWire) => boolean,
): WorkItemCompactWire[] {
  const at = (item: WorkItemCompactWire) => (fresh(item) ? Infinity : Date.parse(item.updatedAt) || 0)
  const heads = lists.map(() => 0)
  const out: WorkItemCompactWire[] = []
  for (;;) {
    let pick = -1
    for (let i = 0; i < lists.length; i++) {
      if (heads[i] >= lists[i].length) continue
      if (pick === -1 || at(lists[i][heads[i]]) > at(lists[pick][heads[pick]])) pick = i
    }
    if (pick === -1) return out
    out.push(lists[pick][heads[pick]++])
  }
}

export function ClosedColumnHeader({ count, onCollapse }: { count: number; onCollapse: () => void }) {
  return (
    <button
      type="button"
      data-testid="board-closed-collapse"
      aria-label="Collapse the closed column"
      onClick={onCollapse}
      data-board-column-head=""
      className="focus-outline sticky top-0 z-[2] flex items-center gap-2 px-[11px] pb-2.5 pt-0.5 text-left max-[700px]:static"
    >
      <Check size={13} aria-hidden className="text-[var(--system-green)]" />
      <span className="text-[13px] font-semibold text-[var(--text-secondary)]">Closed</span>
      <span className="text-[12px] tabular-nums text-[var(--text-quaternary)]">{count}</span>
      <ChevronRight size={12} aria-hidden className="ml-auto rotate-180 text-[var(--text-quaternary)]" />
    </button>
  )
}
