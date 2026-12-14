import { ArrowUpRight, Calendar, CalendarClock, Clock, LoaderCircle, Send, UserRound } from "@/components/ui/icon"
import type { DepartmentSummaryWire, Employee, LinkedSessionWire, WorkItemDetailWire } from "@/lib/api"
import { useOpenSession } from "@/components/chat/file-open-context"
import { STATUS_LABEL, priorityLabel } from "@/lib/todos"
import { EmployeeAvatar, OPERATOR_DEFAULT_EMOJI } from "@/components/ui/employee-avatar"
import { StatusCircle } from "../state-glyph"
import { StopCauseLead } from "../board/stop-cause"
import { sessionIdFromActor, type SessionTreeWire } from "@/lib/session-tree-api"
import { isSessionWaiting, SESSION_WAITING_COLOR } from "@/lib/session-waiting"
import { SessionRef } from "./session-ref"
import { DetachedHolderLine } from "./dispatch-holder"
import { LabelChip, RemoveButton } from "./label-chip"
import { RailKicker, RailRow, RailPriorityBars, formatDueLong } from "./rail-rows"
import { AutoStartRow } from "./auto-start-row"
import { SprintRailRow } from "../sprints/sprint-rail-row"
import { ParentRailRow } from "./parent-rail-row"
import { displayNameOf, formatRelativeTime } from "../util"
import { isMemberIdentity, LastTouchedBy, MemberChip, useViewer } from "../attribution"
import { agentOf, PersonCircle, PersonName, personRowFor, removePersonLabel, waitsOnOperator } from "../assignee-circles"
import { Button } from "@/components/ui/button"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { formatWhen } from "@/lib/schedule-time"

/* Todos v2 slice 6 — the chrome-free properties rail (design-doc §7.2/§7.3,
 * mock task-detail.html). No inset boxes: quiet rows on the page surface, the
 * whitespace is the design. Rows are flat at rest; interactive rows wash on
 * hover and grow a trailing chevron (120ms) — the whole row is the click
 * target, and while its popover is open the row keeps the wash (anchored
 * state, polish law 1). Rail rhythm: top pad 8, group gap 32 (law 10).
 *
 * Properties only (spec 014 FR-043): status, people, priority, labels, Dispatch
 * (who holds it, Open / Detach, Auto-start), Schedule (start and due dates),
 * details and spend. Nothing that has its own tab on the page repeats here:
 * the session tree is the Sessions tab, attachments are Files, sub-tasks are
 * Sub-tasks, and comments and history are Comments and Activity. */


export interface RailPickers {
  /** Task 6 mounts the picker surfaces here, keyed by row. Absent = read row. */
  status?: React.ReactNode
  rowFor?: (row: "status" | "priority" | "assignee" | "person" | "labels" | "department" | "start" | "due" | "dispatchLater") => {
    onOpen: () => void
    open: boolean
    picker: React.ReactNode
    /** Agent and person rows: drops the value without opening the picker at all. */
    onClear?: () => void
  } | undefined
}

const LIVE_RAIL_STATES = new Set(["running", "waiting"])

export function PropsRail({
  detail,
  byName,
  departments,
  rowFor,
  railSession,
  idleSession,
  dispatchPending,
  onDispatch,
  onCancelScheduledDispatch,
  sessionTree,
}: {
  detail: WorkItemDetailWire
  byName: Map<string, Employee>
  departments: DepartmentSummaryWire[] | undefined
  rowFor?: RailPickers["rowFor"]
  railSession?: LinkedSessionWire
  /** The assignee's session idle between turns on an executing Todo: Dispatch would be refused, so the rail offers to resume it. */
  idleSession?: LinkedSessionWire
  dispatchPending?: boolean
  onDispatch?: () => void
  /** Cancels the Todo's scheduled dispatch. Absent: the row shows the time and offers no Cancel. */
  onCancelScheduledDispatch?: () => void
  sessionTree?: SessionTreeWire
}) {
  const openSession = useOpenSession()
  const { operatorControls } = useTodoCapabilities()
  const item = detail.workItem
  const labels = detail.labels ?? []
  const dept = item.department ? departments?.find((d) => d.slug === item.department) : undefined
  const deptTitle = item.department ? item.department.charAt(0).toUpperCase() + item.department.slice(1) : "No department"
  const createdBySession = sessionIdFromActor(item.createdBy)
  const viewer = useViewer()
  const createdByLabel = !item.createdBy || item.createdBy === "operator"
    ? (viewer === "member" ? "Operator" : "You")
    : displayNameOf(item.createdBy, byName, viewer)
  const overdue = !!item.dueAt && Date.parse(item.dueAt) < Date.now()
  // The gateway's answer, not a guess from the rail session's state: Dispatch is on offer only when it would start.
  const dispatch = sessionTree?.dispatch
  const holderId = dispatch && !dispatch.allowed ? dispatch.sessionId : undefined
  const railSessionLive = LIVE_RAIL_STATES.has(railSession?.status ?? "")
  const railSessionWaiting = isSessionWaiting(railSession?.status)

  // Armed Todos exist only in the backlog: the gateway starts them at the time and disarms on any other move.
  const armed = item.status === "backlog" ? detail.scheduledDispatch ?? null : null
  const showHolder = !!railSession && railSession.id !== holderId
  const showDispatch = showHolder || (!!dispatch && !dispatch.allowed) || (!!dispatch?.allowed && !!onDispatch) || operatorControls || !!armed

  const pick = (row: Parameters<NonNullable<RailPickers["rowFor"]>>[0]) => rowFor?.(row)

  const statusPick = pick("status")
  const prioPick = pick("priority")
  const assigneePick = pick("assignee")
  const personPick = personRowFor(pick, item, viewer)
  const removeLabel = removePersonLabel(item, viewer)
  const agent = agentOf(item.assignee)
  const labelsPick = pick("labels")
  const deptPick = pick("department")
  const startPick = pick("start")
  const duePick = pick("due")
  const dispatchLaterPick = pick("dispatchLater")
  // An armed Todo still has a future start date, which the gateway refuses a plain Dispatch for; pressing it there means now.
  const dispatchOffered = !!onDispatch && (!!dispatch?.allowed || (!!armed && dispatch?.code === "TODO_START_DATE_AHEAD"))
  const dispatchLaterOffered = !armed && item.status === "backlog" && !!dispatchLaterPick && (!!dispatch?.allowed || dispatch?.code === "TODO_START_DATE_AHEAD")

  return (
    <aside data-testid="task-props-rail" className="relative rounded-[var(--radius-lg)] bg-surface-secondary p-4">
      <RailKicker>Properties</RailKicker>
      <div className="relative">
        <RailRow testId="rail-status" label="Status" onOpen={statusPick?.onOpen} open={statusPick?.open}>
          <StatusCircle status={item.status} size={18} decorative />
          {STATUS_LABEL[item.status]}
        </RailRow>
        {statusPick?.picker}
        {/* What a blocked Todo waits on and whose move it is, quiet under the status. The reason is a comment in the thread. */}
        {item.status === "blocked" && (
          <StopCauseLead
            item={{ id: item.id, parkedUntil: detail.parkedUntil, unblockHint: detail.unblockHint, waitingOn: detail.waitingOn }}
            className="mb-1 ml-[26px]"
            wrapHint
          />
        )}
      </div>
      <div className="relative">
        <RailRow testId="rail-priority" label="Priority" onOpen={prioPick?.onOpen} open={prioPick?.open}>
          <RailPriorityBars priority={item.priority} />
          {priorityLabel(item.priority)}
        </RailRow>
        {prioPick?.picker}
      </div>
      <div className="relative">
        <RailRow testId="rail-assignee" label="Agent" onOpen={assigneePick?.onOpen} open={assigneePick?.open}>
          {agent ? (
            <>
              <EmployeeAvatar name={agent} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" />
              {displayNameOf(agent, byName, viewer)}
            </>
          ) : waitsOnOperator(item) ? (
            <>
              <EmployeeAvatar name="operator" fallback={OPERATOR_DEFAULT_EMOJI} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" />
              {viewer === "member" ? "Needs the operator" : "Needs you"}
            </>
          ) : (
            <>
              <span className="grid size-5 flex-none place-items-center rounded-full border border-dashed border-[var(--text-quaternary)] text-[var(--text-quaternary)]">
                <UserRound size={11} aria-hidden />
              </span>
              <span className="text-[var(--text-tertiary)]">No agent</span>
            </>
          )}
        </RailRow>
        {agent && assigneePick?.onClear && (
          // Sibling, not a child: the row is a button. `right-5` parks the × clear of the row's own trailing disclosure chevron.
          <RemoveButton
            label="Remove agent"
            testId="rail-assignee-clear"
            onClick={assigneePick.onClear}
            className="absolute right-5 top-1/2 size-6 -translate-y-1/2 max-[700px]:size-[34px]"
          />
        )}
        {assigneePick?.picker}
      </div>
      <div className="relative">
        <RailRow testId="rail-person" label="Person" onOpen={personPick?.onOpen} open={personPick?.open}>
          <PersonCircle person={item.humanAssignee} size={20} />
          {item.humanAssignee ? <PersonName person={item.humanAssignee} viewer={viewer} /> : <span className="text-[var(--text-tertiary)]">No person</span>}
        </RailRow>
        {item.humanAssignee && personPick?.onClear && (
          <RemoveButton label={removeLabel} title={removeLabel} testId="rail-person-clear" onClick={personPick.onClear}
            className="absolute right-5 top-1/2 size-6 -translate-y-1/2 max-[700px]:size-[34px]" />
        )}
        {personPick?.picker}
      </div>

      {(operatorControls || labels.length > 0) && <RailKicker later>Labels</RailKicker>}
      {(operatorControls || labels.length > 0) && <div className="relative">
        <div className="flex flex-wrap gap-1.5 pt-1" data-testid="rail-labels">
          {labels.map((label) => (
            <LabelChip key={label.id} label={label} />
          ))}
          {labelsPick && (
            <button
              type="button"
              data-testid="rail-labels-add"
              aria-label="Edit labels"
              onClick={labelsPick.onOpen}
              className="focus-outline flex h-[22px] items-center rounded-[11px] bg-[var(--fill-tertiary)] px-[9px] text-[11.5px] font-medium text-[var(--text-quaternary)] outline-none hover:text-[var(--text-secondary)]"
            >
              +
            </button>
          )}
        </div>
        {labelsPick?.picker}
      </div>}

      {/* Dispatch: who holds the Todo now, Open / Detach, or the button that starts it; and whether the board walk may. */}
      {showDispatch && <RailKicker later>Dispatch</RailKicker>}
      <div data-testid="rail-dispatch-group">
        {showHolder && railSession && (
          <button
            type="button"
            data-testid="rail-dispatch-session"
            data-session-id={railSession.id}
            onClick={() => openSession(railSession.id)}
            className="focus-outline group/dispatch relative -mx-2 flex min-h-[34px] w-[calc(100%+16px)] items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-[length:var(--text-subheadline)] font-medium text-[var(--text-primary)] outline-none hover:bg-[var(--fill-quaternary)]"
          >
            {/* The pulse says "working", so it is spent only on a session that is:
                the rail now offers a finished attempt too, and a finished attempt
                that pretends to be live is worse than no chip at all. */}
            <span
              className={`size-1.5 flex-none rounded-full ${
                railSessionWaiting
                  ? ""
                  : railSessionLive
                    ? "bg-[var(--system-blue)] motion-safe:animate-[hundredfold-pulse_1.4s_ease-in-out_infinite]"
                    : "bg-[var(--fill-primary)]"
              }`}
              style={railSessionWaiting ? { background: SESSION_WAITING_COLOR } : undefined}
              aria-hidden
            />
            <span className="min-w-0 truncate">
              {railSession.employee ? displayNameOf(railSession.employee, byName) : "A session"}{" "}
              <span className="font-normal text-[var(--text-tertiary)]">
                {railSessionWaiting ? "waiting" : railSessionLive ? "working" : "worked this"}
              </span>
            </span>
            <ArrowUpRight size={12} aria-hidden className="ml-auto text-[var(--text-quaternary)] opacity-0 transition-opacity group-hover/dispatch:opacity-100" />
          </button>
        )}
        {dispatch && !dispatch.allowed && !(armed && dispatch.code === "TODO_START_DATE_AHEAD") && <DetachedHolderLine dispatch={dispatch} tree={sessionTree} byName={byName} resumeId={idleSession?.id} />}
        {armed && (
          <div className="relative my-1">
            <div data-testid="rail-scheduled-dispatch" className="rounded-[var(--radius-md)] bg-[var(--accent-soft)] px-2.5 py-2 text-[length:var(--text-subheadline)] font-medium text-[var(--accent-soft-foreground)]">
              <div className="flex min-h-[22px] items-center gap-1.5">
                <Clock size={14} aria-hidden className="flex-none" />
                <span className="min-w-0">
                  Dispatches <span className="tabular-nums">{formatWhen(armed.at)}</span>
                  {armed.by.startsWith("session:") && <span className="font-normal opacity-80"> · set by an agent</span>}
                </span>
              </div>
              {/* Under the time, in line with its text: the rail is too narrow for the time and both actions on one line. */}
              <div className="-ml-2 mt-0.5 flex items-center gap-1 pl-[20px]">
                {dispatchLaterPick && (
                  <Button type="button" size="sm" variant="ghost" data-testid="rail-scheduled-dispatch-change" className="max-md:min-h-11 max-md:min-w-11" aria-haspopup="menu" aria-expanded={dispatchLaterPick.open} onClick={dispatchLaterPick.onOpen}>
                    Change
                  </Button>
                )}
                {onCancelScheduledDispatch && (
                  <Button type="button" size="sm" variant="ghost" data-testid="rail-scheduled-dispatch-cancel" className="max-md:min-h-11 max-md:min-w-11" title="Cancel and clear the start date" onClick={onCancelScheduledDispatch}>
                    Cancel
                  </Button>
                )}
              </div>
            </div>
            {dispatchLaterPick?.picker}
          </div>
        )}
        {(dispatchOffered || dispatchLaterOffered) && (
          // Dispatch and Dispatch later… side by side (the mock-up's pair); they wrap on a narrow rail.
          <div className="relative flex flex-wrap items-center gap-x-1">
            {dispatchOffered && (
              <button
                type="button"
                data-testid="rail-dispatch"
                disabled={dispatchPending}
                onClick={onDispatch}
                className="focus-outline relative -mx-2 flex min-h-[34px] items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-[length:var(--text-subheadline)] font-medium text-[var(--text-primary)] outline-none hover:bg-[var(--fill-quaternary)] disabled:cursor-wait disabled:text-[var(--text-tertiary)] max-md:min-h-11"
              >
                {dispatchPending ? <LoaderCircle size={14} aria-hidden className="animate-spin text-[var(--text-tertiary)]" /> : <Send size={14} aria-hidden className="text-[var(--text-tertiary)]" />}
                {dispatchPending ? "Starting Dispatcher…" : armed ? "Dispatch now" : "Dispatch"}
              </button>
            )}
            {dispatchLaterOffered && dispatchLaterPick && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="rail-dispatchLater"
                  aria-label="Dispatch later"
                  aria-haspopup="menu"
                  aria-expanded={dispatchLaterPick.open}
                  className="ml-auto max-md:min-h-11"
                  onClick={dispatchLaterPick.onOpen}
                >
                  <Clock size={14} aria-hidden />
                  Dispatch later…
                </Button>
                {dispatchLaterPick.picker}
              </>
            )}
          </div>
        )}

        {operatorControls && <AutoStartRow detail={detail} />}
      </div>

      <RailKicker later>Schedule</RailKicker>
      <div data-testid="rail-schedule">
        <div className="relative">
          <RailRow quiet testId="rail-start" label="Start date" onOpen={startPick?.onOpen} open={startPick?.open}>
            <CalendarClock size={14} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
            {item.startAt ? (
              <span>Starts {formatDueLong(item.startAt)}</span>
            ) : (
              <span className="text-[var(--text-tertiary)]">No start date</span>
            )}
          </RailRow>
          {startPick?.picker}
        </div>
        <div className="relative">
          <RailRow quiet testId="rail-due" label="Due date" onOpen={duePick?.onOpen} open={duePick?.open}>
            <Calendar size={14} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
            {item.dueAt ? (
              <span className={overdue ? "text-[var(--system-red)]" : undefined}>Due {formatDueLong(item.dueAt)}</span>
            ) : (
              <span className="text-[var(--text-tertiary)]">No due date</span>
            )}
          </RailRow>
          {duePick?.picker}
        </div>
      </div>

      <RailKicker later>Details</RailKicker>
      <div className="relative">
        <RailRow quiet testId="rail-department" label="Department" onOpen={deptPick?.onOpen} open={deptPick?.open}>
          <span
            className="w-4 text-center text-[11px] font-normal text-[var(--text-quaternary)]"
            style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}
          >
            {dept?.prefix ?? "—"}
          </span>
          {deptTitle}
        </RailRow>
        {deptPick?.picker}
      </div>
      {operatorControls && <ParentRailRow key={item.id} detail={detail} />}
      {operatorControls && <SprintRailRow detail={detail} editable={!!rowFor} />}
      <RailRow quiet testId="rail-created-by">
        <UserRound size={14} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
        {createdBySession ? <SessionRef sessionId={createdBySession} byName={byName} />
          : isMemberIdentity(item.createdBy, viewer) ? <MemberChip identity={item.createdBy!} size={16} /> : createdByLabel}
        <span className="text-[12px] font-normal text-[var(--text-quaternary)]">· created {formatRelativeTime(item.createdAt)}</span>
        <LastTouchedBy events={detail.events} />
      </RailRow>
      {operatorControls && detail.spendUsd !== null && <RailRow quiet testId="rail-spend">
        <span className="text-[11px] font-normal text-[var(--text-quaternary)]" style={{ fontFamily: "var(--font-code)" }}>
          ${detail.spendUsd.toFixed(2)}
        </span>
        {item.budgetUsd != null && item.budgetUsd > 0 && (
          <>
            <span className="h-[3px] w-14 overflow-hidden rounded-[2px] bg-[var(--fill-secondary)]" aria-hidden>
              <span
                className="block h-full rounded-[2px] bg-[var(--accent)]"
                style={{ width: `${Math.min(100, Math.round((detail.spendUsd / item.budgetUsd) * 100))}%` }}
              />
            </span>
            <span className="text-[11px] font-normal text-[var(--text-quaternary)]" style={{ fontFamily: "var(--font-code)" }}>
              ${item.budgetUsd % 1 === 0 ? item.budgetUsd.toFixed(0) : item.budgetUsd.toFixed(2)}
            </span>
          </>
        )}
      </RailRow>}
    </aside>
  )
}
