import type { ReactNode } from "react"
import { Search } from "@/components/ui/icon"

/* The cards a board shows instead of columns when it has nothing to draw.
 *
 * An ordinary empty board still celebrates quietly — the columns and their
 * quick-adds ARE its empty state (states mock §6). These two are the boards
 * where silence would read as breakage: one the operator filtered down to
 * nothing, and one that is empty until they fill it themselves. */

function EmptyCard(
  { icon, title, caption, action, testId, belowFilterBar }:
  {
    icon: ReactNode
    title: string
    caption: string
    action?: { label: string; onClick: () => void; testId: string }
    testId: string
    belowFilterBar?: boolean
  },
) {
  return (
    <div className={`flex justify-center px-6 pb-10 ${belowFilterBar ? "pt-11" : "pt-14"}`} data-testid={testId}>
      <div className="flex w-[330px] flex-col items-center rounded-[var(--radius-xl)] bg-[var(--bg-secondary)] p-[36px_24px] text-center shadow-[var(--shadow-card)]">
        <div
          className="grid size-16 place-items-center rounded-[22px] bg-[var(--fill-tertiary)] text-[var(--text-tertiary)]"
          style={{ boxShadow: "var(--inset-shine)" }}
          aria-hidden
        >
          {icon}
        </div>
        <div className="mt-4 text-[20px] font-bold tracking-[-0.41px] text-[var(--text-primary)]">{title}</div>
        <p className="mt-1.5 text-[14px] leading-[1.5] text-[var(--text-tertiary)]">{caption}</p>
        {action && (
          <button
            type="button"
            data-testid={action.testId}
            onClick={action.onClick}
            className="focus-outline mt-3 rounded-full px-2.5 py-1 text-[13px] font-semibold text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--accent-fill)]"
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  )
}

/** A Project filter none of whose refs name a project the reader may read: the board is empty, never everything. */
export function UnavailableProjectsCard({ onClear, belowFilterBar = false }: { onClear: () => void; belowFilterBar?: boolean }) {
  return (
    <EmptyCard
      icon={<Search size={24} />}
      title="Nothing to show."
      caption="None of the projects in this filter are available."
      action={{ label: "Clear filters", onClick: onClear, testId: "board-clear-filters" }}
      testId="board-projects-unavailable"
      belowFilterBar={belowFilterBar}
    />
  )
}

/** Some of the Project filter's refs name nothing the reader may read: the rest shows, and this says so. */
export function PartUnavailableNote() {
  return (
    <p role="status" data-testid="board-part-unavailable" className="flex-none px-[var(--space-3)] pb-1 pt-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)] md:px-[var(--space-10)]">
      Part of this board is not available.
    </p>
  )
}

/** Filtered-empty always offers the way back (states mock §6). */
export function FilteredEmptyCard({
  count,
  onClear,
  testId = "board-filtered-empty",
  clearTestId = "board-clear-filters",
  belowFilterBar = false,
}: {
  count: number
  onClear: () => void
  testId?: string
  clearTestId?: string
  /** The filter bar above already leaves a 12px gap, so the top padding is 12px less. */
  belowFilterBar?: boolean
}) {
  const caption =
    count === 1 ? "One filter is set on this board."
    : count === 2 ? "Two filters are set on this board."
    : `${count} filters are set on this board.`
  return (
    <EmptyCard
      icon={<Search size={24} />}
      title="No todos match."
      caption={caption}
      action={{ label: "Clear filters", onClick: onClear, testId: clearTestId }}
      testId={testId}
      belowFilterBar={belowFilterBar}
    />
  )
}
