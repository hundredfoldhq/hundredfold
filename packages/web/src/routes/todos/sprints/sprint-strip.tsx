import { CalendarRange, ChevronDown } from "@/components/ui/icon"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { SprintWire } from "@/lib/sprint-api"
import { resolveSprintFilter, sprintDates, useSprints, useStartSprint, sprintErrorMessage } from "./use-sprints"
import { InlineMessage } from "@/components/ui/inline-message"

/* The line under the filter row while the board is scoped to a sprint: which
 * sprint, its dates and goal, how much of it is still open, and the one
 * lifecycle move that fits its state — Start for a planned sprint, Complete for
 * the running one. Scoped to `active` with nothing running, it says so instead
 * of showing an empty board with no explanation. The actions sit behind one menu rather than as buttons the row
 * carries all the time. */

const TRIGGER_CLASS =
  "focus-outline inline-flex flex-none items-center gap-1.5 rounded-full bg-[var(--fill-tertiary)] px-3 text-[12px] font-medium text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] max-md:min-h-11 md:h-[28px]"
/** One line of the strip: the trigger's height, so the icon and the summary's first line centre on it. */
const ROW_CLASS = "min-h-11 md:min-h-7"
const MENU_CLASS = "w-[min(260px,calc(100vw-24px))] rounded-[var(--radius-xl)] p-2"
const ITEM_CLASS =
  "min-h-11 cursor-pointer rounded-[10px] px-3 text-[length:var(--text-subheadline)] text-[var(--text-primary)] focus:bg-[var(--fill-secondary)]"

export function SprintStrip({ filter, onManage, onComplete }: {
  filter: string
  onManage: () => void
  onComplete: (sprintId: string) => void
}) {
  const sprints = useSprints()
  const start = useStartSprint()
  if (filter === "none" || !sprints.data) return null
  const sprint = resolveSprintFilter(sprints.data, filter)
  const running = sprints.data.find((s) => s.status === "active")

  return (
    <div
      data-testid="sprint-strip"
      className="mt-3 flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2 text-[length:var(--text-footnote)] text-[var(--text-secondary)]"
    >
      {/* The icon and the summary wrap inside their own box, so the trigger stays on the first line at the right
          however narrow the pane gets, and every line of the summary sits at the same distance from the next. */}
      <div className="flex min-w-0 flex-1 items-start gap-x-3">
        <span className={`flex flex-none items-center ${ROW_CLASS}`}>
          <CalendarRange size={14} aria-hidden className="text-[var(--text-tertiary)]" />
        </span>
        {sprint ? <SprintSummary sprint={sprint} /> : (
          <span className={`flex items-center ${ROW_CLASS}`}>
            {filter === "active" ? "No sprint is running." : "That sprint no longer exists."}
          </span>
        )}
      </div>
      <SprintActionsMenu
        sprint={sprint}
        running={running}
        starting={start.isPending}
        onStart={(id) => start.mutate(id)}
        onComplete={onComplete}
        onManage={onManage}
      />
      {start.isError && (
        <InlineMessage level="error" size="caption" as="span" className="basis-full">
          {sprintErrorMessage(start.error, "Couldn't start the sprint")}
        </InlineMessage>
      )}
    </div>
  )
}

/** Every sprint action the strip offers, behind one trigger: Start for a planned sprint (held while another runs),
 *  Complete for the running one, and the way into the planner, which is always there. */
function SprintActionsMenu({ sprint, running, starting, onStart, onComplete, onManage }: {
  sprint: SprintWire | undefined
  running: SprintWire | undefined
  starting: boolean
  onStart: (sprintId: string) => void
  onComplete: (sprintId: string) => void
  onManage: () => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Sprint actions" data-testid="sprint-strip-actions" className={TRIGGER_CLASS}>
          Actions
          <ChevronDown size={10} className="text-[var(--text-quaternary)]" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={MENU_CLASS}>
        {sprint?.status === "active" && (
          <DropdownMenuItem className={ITEM_CLASS} data-testid="sprint-strip-complete" onClick={() => onComplete(sprint.id)}>
            Complete sprint…
          </DropdownMenuItem>
        )}
        {sprint?.status === "planned" && (
          <DropdownMenuItem
            className={`${ITEM_CLASS} flex-col items-start justify-center gap-0`}
            data-testid="sprint-strip-start"
            disabled={!!running || starting}
            onClick={() => onStart(sprint.id)}
          >
            Start sprint
            {running && (
              <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Complete “{running.name}” first</span>
            )}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={ITEM_CLASS} data-testid="sprint-strip-manage" onClick={onManage}>
          Manage sprints…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const STATE_LABEL: Record<SprintWire["status"], string> = { active: "Active", planned: "Planned", closed: "Closed" }

function SprintSummary({ sprint }: { sprint: SprintWire }) {
  const dates = sprintDates(sprint)
  return (
    <span className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-1 ${ROW_CLASS}`}>
      <span className="max-w-full truncate font-semibold text-[var(--text-primary)]">{sprint.name}</span>
      <span className="flex-none rounded-full bg-[var(--fill-tertiary)] px-2 py-px text-[11px] font-medium text-[var(--text-secondary)]">
        {STATE_LABEL[sprint.status]}
      </span>
      {dates && <span className="flex-none tabular-nums">{dates}</span>}
      {/* Done of total, not "open": the header's open count leaves blocked out,
          and two different "open" numbers on one screen read as a bug. */}
      <span className="flex-none tabular-nums text-[var(--text-tertiary)]">
        {sprint.total - sprint.open} of {sprint.total} done
      </span>
      {sprint.goal && <span className="min-w-0 truncate text-[var(--text-tertiary)]" title={sprint.goal}>{sprint.goal}</span>}
    </span>
  )
}
