import { memo, useCallback, useMemo } from "react"
import { ChevronRight, Clock, CornerDownRight, Flag } from "@/components/ui/icon"
import type { Employee, WorkItemCompactWire, WorkItemOpenDetailWire, WorkItemStatusWire, WorkItemTreeWire } from "@/lib/api"
import { formatTodoDate, isOverdue, startsLater as startIsAhead } from "@/lib/todo-dates"
import { useTimeZone } from "@/hooks/use-time-zone"
import { formatDispatch, formatFullDispatch, startsWords } from "@/lib/schedule-time"
import { CardStatus } from "./card-status"
import { AssigneeCircles } from "../assignee-circles"
import { canAssignFromBoard, circleHasChoice, useAssignTriggers } from "./assign-triggers"
import { AutoDispatchStateMark } from "../auto-dispatch-mark"
import { escalationStopLabel, stopReasonOf } from "../util"
import { CardPlanned } from "./card-planned"
import { CardTree } from "./card-tree"
import { hasStopLead, StopCauseLead, stopLeadKey } from "./stop-cause"
import { KeepToggle } from "./keep-control"
import { MoveToMenu } from "./move-menu"
import { closeGateCounts } from "@/lib/legal-targets"
import { useMember } from "@/hooks/use-principal"
import { ProjectLine } from "../projects/project-line"
import { DecisionStatusRow } from "@/components/decisions/decision-status"
import { MovedLabel } from "../moved-label"

/* The board card, Variant A: four rows, the same four on every card.
 * ID + the person and the agent, status glyph + title, labels + roll-up + sprint, priority + auto-dispatch + due + cost (right edge).
 *
 * Every row is unconditional, so a card's height is settled by its title alone
 * and enrichment landing later cannot push the column around. The price, taken
 * knowingly: the escalation reason and the "Working · 21m"
 * line have no row of their own any more and live on the task page and in the
 * Needs-you view. The status the column used to carry alone is now also on the
 * card, as the glyph — it is what the lost red line escalated through.
 *
 * The card is a plain container, not a control: a button holding buttons is one control whose inside a screen reader
 * cannot reach. The title is its one primary control (it opens the Todo), and its hit area is stretched over the whole
 * card by a pseudo-element, so a press anywhere on the card still opens it. The pin, the "Move to…" menu, the roll-up and
 * the tray are siblings of it, raised above that layer (CARD_CONTROL), each with its own focus stop, and so are the status
 * circle where it opens the status picker and a sub-Todo's parent chip where it opens the parent picker. The ring on a
 * focused title is drawn round the card (globals.css, `[data-board-card]:has(...)`). What carries a native tooltip
 * (the person and agent circles, the state glyph, the sprint chip and a passive parent chip) is raised too, or the stretched layer
 * would take the hover; a click on it reaches the card's own handler and opens the Todo. */

/** What lifts a card's own controls above the title's stretched hit area (the tray and the move menu carry it too). */
const CARD_CONTROL = "relative z-[1]"

export interface CardEnrichment {
  tree?: WorkItemTreeWire
  detail?: WorkItemOpenDetailWire
}

/** Roll-up counts over all descendants (the mock's 2/5 = closed/total). */
export function rollupOf(tree: WorkItemTreeWire | undefined, rootStatus: string): { closed: number; total: number } | null {
  if (!tree) return null
  let total = 0
  let closed = 0
  for (const [status, count] of Object.entries(tree.totals)) {
    total += count ?? 0
    if (status === "done" || status === "cancelled") closed += count ?? 0
  }
  // The totals include the root itself — remove it.
  total -= 1
  if (rootStatus === "done" || rootStatus === "cancelled") closed -= 1
  if (total <= 0) return null
  return { closed, total }
}

/** The one-line why on blocked cards: the gateway's `blockReason` (the comment posted before the move, or a note an
 *  older Todo stored on it), else the reason a guard escalated with, which has no comment. An older payload without
 *  the field falls back to the note on the move. The card face has
 *  no row for it since Variant A; the Needs-you view still does. */
export function reasonOf(item: WorkItemCompactWire, detail: WorkItemOpenDetailWire | undefined): string | null {
  if (item.status !== "blocked") return null
  if (detail?.blockReason !== undefined) return detail.blockReason?.text.trim() || escalationStopLabel(detail.events, item.status)
  return stopReasonOf(detail?.events ?? [], item.status).note
}

/** Vertical anatomy used by the column FLIP dependency. Variant A's four rows
 *  all render unconditionally, so nothing enrichment brings — a cost, a set of
 *  bars, a roll-up chip — can change a card's height any more. What is left is
 *  the stop lead and the project line, and both arrive on the compact wire. */
export function cardLayoutKey(item: WorkItemCompactWire, _enrichment: CardEnrichment | undefined): string {
  return `${stopLeadKey(item)}${Number(!!item.openDecision)}${item.project?.ref ?? ""}`
}

/** Priority bars (polish law 14: bars ride 0.5px high). 3=High strong bars,
 *  1=Low first-bar-only. `muted` renders Medium too, which the board card wants:
 *  a row that disappears at the commonest priority is a row that changes height.
 *  The wire has no urgent level (0..3, spec §3.1). */
export function PriorityGlyph({ priority, muted = false }: { priority: number; muted?: boolean }) {
  if (priority === 2 && !muted) return null
  const strong = priority >= 3
  const low = priority <= 1
  const barColor = strong ? "var(--text-secondary)" : "var(--text-quaternary)"
  return (
    <span
      aria-hidden
      className="relative top-[-0.5px] flex flex-none items-end gap-[1.5px]"
      style={{ height: 10 }}
      data-testid="prio-bars"
      data-priority={priority}
    >
      {[4, 7, 10].map((h, i) => (
        <i
          key={h}
          className="block w-[2.5px] rounded-[1px]"
          style={{ height: h, background: barColor, opacity: low && i > 0 ? 0.35 : 1 }}
        />
      ))}
    </span>
  )
}

const PARENT_CHIP = "flex h-5 min-w-0 items-center gap-1.5 rounded-[10px] bg-[var(--fill-quaternary)] px-2 text-[calc(11px*var(--text-scale))] text-[var(--text-tertiary)]"

/** Which Todo a sub-Todo's card hangs from. Where it `opens`, a press is its own (it neither lifts the card nor opens the Todo) and
 *  the board's click handler opens the parent picker, found by `data-parent-trigger` (card-menu.tsx). */
function ParentChip({ itemId, parentId, title, opens }: { itemId: string; parentId: string; title: string | undefined; opens: boolean }) {
  const words = title ? `Sub-Todo of ${parentId} ${title}` : `Sub-Todo of ${parentId}`
  const face = (
    <>
      <CornerDownRight size={11} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
      <span className="flex-none" style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>{parentId}</span>
      {title && <span className="min-w-0 truncate">{title}</span>}
    </>
  )
  if (!opens) return <div data-testid={`board-parent-${itemId}`} title={words} className={PARENT_CHIP}>{face}</div>
  return (
    <button
      type="button"
      data-testid={`board-parent-${itemId}`}
      data-parent-trigger=""
      aria-haspopup="menu"
      aria-label={`${words}. Change parent of ${itemId}`}
      title={words}
      onPointerDown={(event) => event.stopPropagation()}
      className={`${PARENT_CHIP} ${CARD_CONTROL} focus-outline cursor-pointer text-left outline-none transition-colors hover:bg-[var(--fill-secondary)]`}
    >
      {face}
    </button>
  )
}

export interface BoardCardProps {
  item: WorkItemCompactWire
  enrichment?: CardEnrichment
  byName: Map<string, Employee>
  expanded: boolean
  onToggleTree: (id: string) => void
  onOpen: (id: string, item?: WorkItemCompactWire) => void
  onOpenChild: (id: string) => void
  /** Absent where the person may not add sub-tasks from the card. */
  onAddSubTask?: (parentId: string, title: string) => void
  /** Keep this Todo on Home, or take it off. Absent = no keep affordance. */
  onKeep?: (vars: { id: string; kept: boolean }) => void
  /** Drag lift entry point (the drag hook owns pointer capture). */
  onLiftPointerDown?: (event: React.PointerEvent, item: WorkItemCompactWire) => void
  /** Offers "Move to…" on the card, the phone's way to change column. Absent = no action. */
  onMove?: (item: WorkItemCompactWire, to: WorkItemStatusWire) => void
  /** With `onMove`: lists "View as board" in that menu. Absent = no row. */
  onViewAsBoard?: (id: string) => void
  dragging?: boolean
  /** Rendered as the floating drag preview: lifted treatment, inert. */
  ghost?: boolean
  /** A flattened sub-board ("All levels"): the Todos of every level sit side by side, so the roll-up is a plain count with
   *  no tray to open (the sub-Todos are cards of their own on this board). */
  flat?: boolean
  /** On a flattened sub-board, the Todo this one hangs from when that is not the board's root. The title is absent until the root's tree lands. */
  parentChipId?: string
  parentChipTitle?: string
}

export const BoardCard = memo(function BoardCard({
  item,
  enrichment,
  byName,
  expanded,
  onToggleTree,
  onOpen,
  onOpenChild,
  onAddSubTask,
  onKeep,
  onLiftPointerDown,
  onMove,
  onViewAsBoard,
  dragging,
  ghost,
  flat,
  parentChipId,
  parentChipTitle,
}: BoardCardProps) {
  const tree = enrichment?.tree
  const detail = enrichment?.detail
  const rollup = useMemo(() => rollupOf(tree, item.status), [tree, item.status])
  const priority = tree?.root.priority ?? detail?.workItem.priority ?? 2
  // Cost shows for the operator whenever the gateway reports one (the Todo's tree not yet loaded reads as $0.00, so a
  // card keeps its height). A member is never shown cost, and the gateway sends null for them.
  const spendUsd = tree?.spendUsd ?? 0
  const member = useMember() !== null
  const assignTriggers = useAssignTriggers()
  const showCost = !member && tree?.spendUsd !== null
  const zone = useTimeZone()
  const overdue = !!item.dueAt && isOverdue(item.dueAt, item.dueDateOnly === true, zone, Date.now())
  // Shown only while it holds the Todo: a first start from the backlog, before the date.
  const startsLater = item.status === "backlog" && !!item.startAt && startIsAhead(item.startAt, item.startDateOnly === true, zone, Date.now())
  // A start date that is also a dispatch (the Todo starts itself then) reads as a clock, not as a hold.
  const dispatchesAt = item.status === "backlog" ? item.scheduledDispatch?.at ?? null : null
  const starts = dispatchesAt ? startsWords(formatDispatch(item, dispatchesAt, zone)) : ""
  const dispatches = dispatchesAt ? formatFullDispatch(item, dispatchesAt, zone) : ""
  const setByAgent = !!item.scheduledDispatch?.by?.startsWith("session:")
  const addSubTask = useCallback((title: string) => onAddSubTask?.(item.id, title), [item.id, onAddSubTask])

  return (
    <article
      data-board-card={item.id}
      data-testid={`board-card-${item.id}`}
      onPointerDown={(e) => onLiftPointerDown?.(e, item)}
      // A press on a passive child that is raised for its tooltip (globals.css) lands on that child, not on the title's
      // stretched layer, and opens the Todo all the same. The title's own click, and every control's, are theirs.
      onClick={(e) => {
        if (!(e.target as Element).closest("button, a, input, [data-board-card-tree]")) onOpen(item.id, item)
      }}
      className={[
        // A phone card never skips its render: an estimated height moved the container's scrollHeight 2721 → 3981 mid-commit and scroll anchoring chased it to an edge. Desktop keeps skipping, at a fixed intrinsic size rather than `auto`, which remembers each card's last rendered height and revises it mid-scroll (8129 → 6112).
        "group relative flex cursor-pointer select-none flex-col gap-2 rounded-[var(--radius-md)] p-3 transition-colors duration-150 [content-visibility:auto] [contain-intrinsic-size:137px] max-[700px]:[content-visibility:visible] max-[700px]:[contain-intrinsic-size:auto]",
        ghost
          ? "bg-[var(--bg-tertiary)] shadow-[var(--shadow-overlay)]"
          : "bg-[var(--bg-secondary)] shadow-[var(--shadow-ambient),var(--shadow-subtle),var(--inset-shine)] hover:bg-[var(--bg-tertiary)]",
        dragging ? "opacity-0" : "",
      ].join(" ")}
    >
      {/* The gateway files the question as the Todo's unblock hint, so the stop lead would say it a second time above the decision row. */}
      {hasStopLead(item) && !item.openDecision && <StopCauseLead item={item} />}

      <ProjectLine item={item} />

      {/* Row 1 — which Todo, and whose (the person's circle, then the agent's). The row is as tall as the ID's own line
       *  rather than as tall as the avatar: centring 11px text inside a 20px
       *  disc pushes it 6px below the inset the left edge sets, which is the
       *  top-heaviness this face exists to fix. The disc overflows the row
       *  evenly instead, so the ID's gap from the top reads as its gap from the
       *  left. */}
      <div className="flex h-3.5 items-center gap-2">
        <span
          className="flex-none whitespace-nowrap leading-none tracking-[.04em] text-[calc(11px*var(--text-scale))] text-[var(--text-tertiary)]"
          style={{ fontFamily: "var(--font-code)" }}
        >
          {item.id}
        </span>
        <span className="ml-auto flex min-w-0 items-center gap-1">
          {/* Hover-revealed here alone: the resting face is a fixed grid, and a
           *  pin at rest in the row the avatar owns competes with it on every
           *  card. The list row and the task page still show it at rest. */}
          {onKeep && !ghost && (
            <KeepToggle
              id={item.id}
              kept={item.kept}
              onToggle={onKeep}
              className={`${CARD_CONTROL} opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100`}
            />
          )}
          {/* The label gives way before the name: it shortens to an ellipsis, the chip keeps its width. */}
          {item.movedToAnotherBoard && <MovedLabel testId={`board-moved-${item.id}`} className="min-w-0 shrink" />}
          <AssigneeCircles assignee={item.assignee} humanAssignee={item.humanAssignee} byName={byName} assignId={assignTriggers && !ghost && canAssignFromBoard(item) && circleHasChoice(item, byName, member) ? item.id : undefined} personOwned={item.personalBoard === true} />
          {onMove && !ghost && <MoveToMenu item={item} held={tree && closeGateCounts(tree.root)} onMove={onMove} onViewAsBoard={rollup ? onViewAsBoard : undefined} />}
        </span>
      </div>

      {/* Row 2 — the state, then the only primary ink on the card. */}
      <div className="flex items-start gap-2">
        <CardStatus item={item} opens={assignTriggers && !ghost && !member} />
        {/* The primary control. Not positioned itself: its pseudo-element is placed against the card, and a clamped
         *  title's own `overflow: hidden` would otherwise clip the stretch to the text. */}
        {ghost ? (
          <div className="line-clamp-2 min-w-0 text-[calc(15px*var(--text-scale))] font-medium leading-[1.3] text-[var(--text-primary)] max-[700px]:text-[calc(16px*var(--text-scale))]">
            {item.title}
          </div>
        ) : (
          <button
            type="button"
            data-testid={`board-card-open-${item.id}`}
            data-board-card-open={item.id}
            aria-label={`${item.id} ${item.title}`}
            onClick={() => onOpen(item.id, item)}
            className="min-w-0 cursor-pointer text-left outline-none after:absolute after:inset-0 after:content-['']"
          >
            <span className="line-clamp-2 block text-[calc(15px*var(--text-scale))] font-medium leading-[1.3] text-[var(--text-primary)] max-[700px]:text-[calc(16px*var(--text-scale))]">
              {item.title}
            </span>
          </button>
        )}
      </div>

      {/* A waiting decision: its question and whose move it is, in words. The board card's own fixed grid takes it as one row. */}
      {item.openDecision && <DecisionStatusRow decision={item.openDecision} clamp />}

      {/* Row 3 — labels, roll-up, sprint. Fixed height so a chip arriving with
       *  enrichment fills the row instead of growing it.
       *
       *  The labels are what yield when the row runs out of width, never the
       *  roll-up: it is the only way into the sub-task tray from the board, and
       *  a third label in a 240px column pushed it clean past the row's clipped
       *  edge — still in the DOM, zero pixels wide, unclickable. Ornament
       *  truncates; the control keeps its intrinsic width. */}
      <div className="flex h-5 items-center gap-[5px] overflow-hidden">
        {item.labels?.map((label) => (
          <span
            key={label.id}
            className="flex h-5 min-w-0 items-center gap-[5px] rounded-[10px] bg-[var(--fill-tertiary)] px-2 text-[calc(11px*var(--text-scale))] font-medium text-[var(--text-secondary)]"
          >
            <span className="size-[5px] flex-none rounded-full" style={{ background: label.color ?? "var(--text-quaternary)" }} />
            <span className="truncate">{label.name}</span>
          </span>
        ))}
        {rollup && flat && (
          <span
            data-testid={`board-rollup-${item.id}`}
            aria-label={`${rollup.closed} of ${rollup.total} sub-Todos done`}
            className="flex h-5 flex-none items-center rounded-[10px] bg-[var(--fill-tertiary)] px-2 text-[calc(11px*var(--text-scale))] font-medium tabular-nums text-[var(--text-secondary)]"
          >
            {rollup.closed}/{rollup.total}
          </span>
        )}
        {rollup && !flat && (
          <button
            type="button"
            data-testid={`board-rollup-${item.id}`}
            aria-expanded={expanded}
            aria-label={`${rollup.closed} of ${rollup.total} sub-Todos done — ${expanded ? "collapse" : "expand"}`}
            onClick={(e) => {
              e.stopPropagation()
              onToggleTree(item.id)
            }}
            onPointerDown={(e) => e.stopPropagation()}
            className={`${CARD_CONTROL} focus-outline flex h-5 flex-none items-center gap-1 rounded-[10px] bg-[var(--fill-tertiary)] py-0 pl-[5px] pr-2 text-[calc(11px*var(--text-scale))] font-medium tabular-nums text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)]`}
          >
            <ChevronRight
              size={10}
              aria-hidden
              className={`text-[var(--text-quaternary)] transition-transform duration-200 ${expanded ? "rotate-90" : ""}`}
            />
            {rollup.closed}/{rollup.total}
          </button>
        )}
        {/* The sprint, beside the roll-up. Absent without a sprint (no "No sprint" chip). It is ornament, like the
         *  labels: it shrinks to an ellipsis, the full name on hover, and the roll-up keeps its width. */}
        {item.sprint && (
          <span
            data-testid={`board-sprint-${item.id}`}
            title={`Sprint: ${item.sprint.name}`}
            aria-label={`Sprint ${item.sprint.name}`}
            className="flex h-5 min-w-0 items-center gap-1 rounded-[10px] bg-[var(--fill-quaternary)] px-2 text-[calc(11px*var(--text-scale))] font-medium text-[var(--text-tertiary)]"
          >
            <Flag size={10} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
            <span className="truncate">{item.sprint.name}</span>
          </span>
        )}
      </div>

      {parentChipId && (
        // Moving a Todo is the operator's, as on the Todo page: for anyone else the chip only says where it hangs.
        <ParentChip itemId={item.id} parentId={parentChipId} title={parentChipTitle} opens={assignTriggers && !ghost && !member} />
      )}

      {/* Row 4 — the priority, whether the walk starts it, and when it is due, with what it has cost pinned to the right edge. The priority is always
       *  there, so the row is too, and the cost renders at $0.00: a row that only some cards have is a row that changes
       *  heights. A member does not see what a Todo has cost, so for them it holds the priority and any dates. */}
      <div className="flex min-h-4 items-center gap-2 text-[calc(11px*var(--text-scale))]">
        <PriorityGlyph priority={priority} muted />
        {/* The dates name their year once it is not this one, and an ellipsis must not be what hides it: two that do not fit
         *  side by side stack, and one that does not fit alone breaks. Only a dispatch chip sends them to a line of their own. */}
        <div className={`flex min-w-0 flex-1 items-center gap-x-2 gap-y-0.5 ${dispatchesAt ? "flex-wrap" : ""}`}>
          {dispatchesAt && (
            // The Hero start chip: a clock and "Starts Mon 09:00" on the accent-soft ground. The full date and time, and who set
            // it, are in its tooltip and its accessible name, so on a narrow card its text may truncate: the cost beside it may not.
            <span
              data-testid="card-dispatches"
              role="img"
              aria-label={`${starts}. Dispatches ${dispatches}${setByAgent ? ", set by an agent" : ""}`}
              title={`Dispatches ${dispatches}${setByAgent ? " · set by an agent" : ""}`}
              className="inline-flex h-5 min-w-0 items-center gap-1 whitespace-nowrap rounded-[10px] bg-[var(--accent-soft)] pl-1.5 pr-2 font-semibold text-[var(--accent-soft-foreground)]"
            >
              <Clock size={12} aria-hidden className="flex-none" />
              <span aria-hidden className="min-w-0 truncate">{starts}</span>
            </span>
          )}
          {/* Beside the priority. A board member's Todos are all created with auto-dispatch off and the field is not sent to
           *  them, so for them the state is unknown and nothing is drawn. */}
          {!ghost && !member && <AutoDispatchStateMark item={item} />}
          {((!dispatchesAt && startsLater) || item.dueAt) && (
            <span className="flex min-w-0 grow flex-wrap justify-end gap-x-[0.25em] text-right">
              {!dispatchesAt && startsLater && (
                <span data-testid="card-starts" className="min-w-0 text-[var(--text-tertiary)]" title="Not started before this date">
                  Starts {formatTodoDate(item.startAt!, item.startDateOnly === true, zone)}
                  {/* The separator ends this date, so that a due date stacked under it does not begin with one. */}
                  {item.dueAt && <span className="ml-1.5">{"· "}</span>}
                </span>
              )}
              {item.dueAt && (
                <span className={`min-w-0 ${overdue ? "text-[var(--system-red)]" : "text-[var(--text-tertiary)]"}`}>
                  {dispatchesAt || startsLater ? "due " : ""}{formatTodoDate(item.dueAt, item.dueDateOnly === true, zone)}
                </span>
              )}
            </span>
          )}
        </div>
        {/* The cost is the row's last item, pinned to the right edge. It never shrinks or wraps: the dates beside it
         *  give way first. */}
        {showCost && (
          <span
            data-testid="card-cost"
            className="flex-none whitespace-nowrap tabular-nums text-[var(--text-quaternary)]"
            style={{ fontFamily: "var(--font-code)" }}
          >
            ${spendUsd.toFixed(2)}
          </span>
        )}
      </div>

      {!ghost && <CardPlanned id={item.id} />}

      {/* In-place tree tray. */}
      {expanded && !flat && tree && (
        <CardTree
          tree={tree}
          cardDepth={item.depth ?? 0}
          byName={byName}
          onOpenChild={onOpenChild}
          onAddSubTask={onAddSubTask ? addSubTask : undefined}
        />
      )}
    </article>
  )
})
