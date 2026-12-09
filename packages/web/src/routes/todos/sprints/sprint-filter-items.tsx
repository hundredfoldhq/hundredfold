import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu"
import type { SprintWire } from "@/lib/sprint-api"
import { MenuCheck } from "../filter-chips"
import { splitSprintChoices } from "./use-sprints"

/* The board's Sprint chip menu: any sprint (clears the choice), then a tick-list of
 * the running one (which follows the sprint as sprints roll over, so it is the one
 * to bookmark), Todos in no sprint, each open sprint and the last few closed ones,
 * which combine, and the way into the planner. Ticking a row leaves the menu open. */

const keepOpen = (event: Event) => event.preventDefault()

export function SprintFilterItems({ value, sprints, onChoose, onManage, itemClassName }: {
  value: readonly string[] | undefined
  sprints: SprintWire[] | undefined
  /** `undefined` clears the choice; any other value is toggled in or out of it. */
  onChoose: (sprint: string | undefined) => void
  onManage?: () => void
  itemClassName: string
}) {
  const { open, closed } = splitSprintChoices(sprints)
  const on = (entry: string) => value?.includes(entry) ?? false
  return (
    <>
      <DropdownMenuItem className={itemClassName} data-testid="filter-sprint-any" onClick={() => onChoose(undefined)}>
        Any sprint<MenuCheck on={!value?.length} />
      </DropdownMenuItem>
      <DropdownMenuItem className={itemClassName} data-testid="filter-sprint-active" onSelect={keepOpen} onClick={() => onChoose("active")}>
        Active sprint<MenuCheck on={on("active")} />
      </DropdownMenuItem>
      <DropdownMenuItem className={itemClassName} data-testid="filter-sprint-none" onSelect={keepOpen} onClick={() => onChoose("none")}>
        Not in a sprint<MenuCheck on={on("none")} />
      </DropdownMenuItem>
      {open.map((sprint) => (
        <DropdownMenuItem key={sprint.id} className={itemClassName} data-testid={`filter-sprint-${sprint.id}`} onSelect={keepOpen} onClick={() => onChoose(sprint.id)}>
          <span className="truncate">{sprint.name}</span>
          <span className="text-[11px] text-[var(--text-quaternary)]">{sprint.status}</span>
          <MenuCheck on={on(sprint.id)} />
        </DropdownMenuItem>
      ))}
      {closed.length > 0 && (
        <DropdownMenuLabel className="px-3 pb-1 pt-2 text-[length:var(--text-caption1)] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
          Closed
        </DropdownMenuLabel>
      )}
      {closed.map((sprint) => (
        <DropdownMenuItem key={sprint.id} className={itemClassName} data-testid={`filter-sprint-${sprint.id}`} onSelect={keepOpen} onClick={() => onChoose(sprint.id)}>
          <span className="truncate text-[var(--text-secondary)]">{sprint.name}</span>
          <MenuCheck on={on(sprint.id)} />
        </DropdownMenuItem>
      ))}
      {onManage && (
        <DropdownMenuItem className={`${itemClassName} mt-1 text-[var(--accent)]`} data-testid="filter-sprint-manage" onClick={onManage}>
          Manage sprints…
        </DropdownMenuItem>
      )}
    </>
  )
}
