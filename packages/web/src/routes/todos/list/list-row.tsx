import { memo } from "react"
import type { Employee, WorkItemCompactWire } from "@/lib/api"
import { StatusCircle } from "../state-glyph"
import { hasStopLead, StopCauseLead } from "../board/stop-cause"
import { KeepToggle, KeptCaption } from "../board/keep-control"
import { AssigneeCircles } from "../assignee-circles"
import { AutoDispatchOffMark } from "../auto-dispatch-mark"
import { formatRelativeTime } from "../util"
import { canAssignFromBoard, circleHasChoice, useAssignTriggers } from "../board/assign-triggers"
import { useMember } from "@/hooks/use-principal"
import { ProjectLine } from "../projects/project-line"

function PriorityBars({ priority }: { priority: number }) {
  const strong = priority >= 3
  const low = priority <= 1
  return (
    <span className="flex h-2.5 w-3 flex-none items-end gap-[1.5px]" aria-label={`Priority ${priority}`}>
      {[4, 7, 10].map((height, index) => (
        <span
          key={height}
          aria-hidden
          className="w-[2.5px] rounded-[1px]"
          style={{
            height,
            background: strong ? "var(--text-secondary)" : "var(--text-quaternary)",
            opacity: low && index > 0 ? 0.35 : 1,
          }}
        />
      ))}
    </span>
  )
}

/** Memoised: the list re-renders whenever a poll, a filter or a group toggle
 *  lands, and a row that was handed the same facts has nothing new to draw. */
export const TodoListRow = memo(function TodoListRow({
  item,
  priority,
  byName,
  now,
  onOpen,
  onKeep,
}: {
  item: WorkItemCompactWire
  priority: number
  byName: Map<string, Employee>
  now: number
  onOpen: (id: string, item: WorkItemCompactWire) => void
  /** Keep this Todo on Home, or take it off. Absent = no keep affordance. */
  onKeep?: (vars: { id: string; kept: boolean }) => void
}) {
  // Where the board gives the circles a menu they are a button of their own, so they sit beside the row's button, not inside it.
  const member = useMember() !== null
  const assignable = useAssignTriggers() && canAssignFromBoard(item) && circleHasChoice(item, byName, member)
  return (
    // `data-todo-row` and `data-todo-row-open` are what the shared card menu (board/card-menu.tsx) finds a row by:
    // right-click anywhere on it, or Shift+F10 / the Menu key on its focused title, opens the same menu a board card has.
    // (Not the board card's own attributes: the board's layout, drag and scroll code reads those to find cards.)
    <div className="flex items-center gap-1" data-todo-row={item.id}>
    <button
      type="button"
      data-todo-row-open={item.id}
      data-testid={`todo-list-row-${item.id}`}
      data-anchor-id={item.id}
      onClick={() => onOpen(item.id, item)}
      className="focus-outline flex min-h-[44px] min-w-0 flex-1 flex-col items-stretch justify-center gap-1 rounded-[var(--radius-md)] px-2.5 py-1 text-left outline-none transition-colors duration-150 hover:bg-[var(--fill-quaternary)] max-[700px]:min-h-[52px]"
    >
      {/* The phone renders rows, not cards, so a stopped Todo says why here too. */}
      {hasStopLead(item) && <StopCauseLead item={item} className="pl-[calc(0.75rem+12px)] max-[700px]:pl-0" />}
      <span className="flex w-full items-center gap-3 max-[700px]:gap-2">
      <PriorityBars priority={priority} />
      <span
        className="w-[66px] flex-none truncate text-[12px] tracking-[.02em] text-[var(--text-quaternary)] max-[700px]:w-[58px]"
        style={{ fontFamily: "var(--font-code)" }}
      >
        {item.id}
      </span>
      <StatusCircle status={item.status} size={16} />
      <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-[var(--text-primary)]">
        {item.title}
      </span>
      <span className="flex flex-none items-center gap-2 max-[700px]:gap-1.5">
        <AutoDispatchOffMark item={item} />
        {(item.labels ?? []).slice(0, 2).map((label) => (
          <span
            key={label.id}
            className="flex h-5 items-center gap-1.5 rounded-full bg-[var(--fill-tertiary)] px-2 text-[11px] font-medium text-[var(--text-tertiary)] max-[700px]:hidden"
          >
            <span className="size-1.5 rounded-full" style={{ background: label.color ?? "var(--text-quaternary)" }} />
            {label.name}
          </span>
        ))}
        <span
          className="w-14 text-right text-[11px] tabular-nums text-[var(--text-quaternary)] max-[700px]:hidden"
          style={{ fontFamily: "var(--font-code)" }}
        >
          {formatRelativeTime(item.updatedAt, now)}
        </span>
        {!assignable && <AssigneeCircles assignee={item.assignee} humanAssignee={item.humanAssignee} byName={byName} />}
      </span>
      </span>
      <ProjectLine item={item} className="pl-[calc(0.75rem+12px)] max-[700px]:pl-[26px]" />
      {/* Under the title, as on the card: above it, the line reads as if it
          belonged to the row before. Home mixes provenance on the phone too. */}
      <KeptCaption item={item} className="pl-[calc(0.75rem+12px)] max-[700px]:pl-[26px]" />
    </button>
      {assignable && <AssigneeCircles assignee={item.assignee} humanAssignee={item.humanAssignee} byName={byName} assignId={item.id} personOwned={item.personalBoard === true} />}
      {/* A sibling, never a child: the row is itself a button. This is a touch
          surface, so the pin shows at rest rather than waiting for a hover. */}
      {onKeep && <KeepToggle id={item.id} kept={item.kept} onToggle={onKeep} className="size-[34px] rounded-[10px]" />}
    </div>
  )
})
