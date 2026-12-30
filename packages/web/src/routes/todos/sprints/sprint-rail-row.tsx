import { useState } from "react"
import { Flag } from "@/components/ui/icon"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { WorkItemDetailWire } from "@/lib/api"
import type { SprintWire, WorkItemSprintRefWire } from "@/lib/sprint-api"
import { RailRow } from "../task-page/rail-rows"
import { MenuCheck } from "../filter-chips"
import { keptByClosedSprint, sprintErrorMessage, useSetWorkItemSprint, useSprints } from "./use-sprints"
import { InlineMessage } from "@/components/ui/inline-message"

/* The task rail's Sprint row: which sprint the Todo is in, and the menu that
 * moves it to another one or out of any. A sub-task has no sprint of its own —
 * it follows its top-level Todo — so its row reads the root's sprint and says
 * so instead of offering a move the gateway would refuse. Closed sprints are
 * history and are never offered as a destination. */

const MENU_CLASS =
  "max-h-[min(420px,70vh)] w-[min(280px,calc(100vw-24px))] overflow-y-auto rounded-[var(--radius-xl)] p-1.5"
const ITEM_CLASS =
  "min-h-10 cursor-pointer gap-2 rounded-[9px] px-2.5 text-[length:var(--text-subheadline)] text-[var(--text-primary)] focus:bg-[var(--fill-tertiary)]"

export function SprintRailRow({ detail, editable }: { detail: WorkItemDetailWire; editable: boolean }) {
  const item = detail.workItem
  const current = detail.sprint ?? null
  const followsRoot = item.parentId != null ? item.rootId ?? item.parentId : null
  const [open, setOpen] = useState(false)
  const sprints = useSprints(editable && !followsRoot && open)
  const move = useSetWorkItemSprint()
  const value = <SprintValue current={current} followsRoot={followsRoot} />

  if (!editable || !movable(item.status, current, followsRoot)) return <RailRow quiet testId="rail-sprint">{value}</RailRow>

  return (
    <div className="relative">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <RailRow quiet testId="rail-sprint" label="Sprint" onOpen={() => {}} open={open}>
            {value}
          </RailRow>
        </DropdownMenuTrigger>
        <SprintMoveMenu
          current={current}
          sprints={sprints.isSuccess ? sprints.data.filter((sprint) => sprint.status !== "closed") : undefined}
          onMove={(sprint) => move.mutate({ id: item.id, sprint })}
        />
      </DropdownMenu>
      {move.isError && (
        <InlineMessage level="error" size="caption" as="div" className="pt-1">
          {sprintErrorMessage(move.error, "Couldn't move the Todo")}
        </InlineMessage>
      )}
    </div>
  )
}

/** A sub-task follows its root, and a finished Todo is its closed sprint's
 *  record: the gateway would refuse either move, so the row is read-only. */
function movable(status: string, current: WorkItemSprintRefWire | null, followsRoot: string | null): boolean {
  return !followsRoot && !keptByClosedSprint(status, current)
}

function SprintValue({ current, followsRoot }: { current: WorkItemSprintRefWire | null; followsRoot: string | null }) {
  return (
    <>
      <Flag size={14} aria-hidden className="flex-none text-[var(--text-quaternary)]" />
      {current ? (
        <span className="min-w-0 truncate">
          {current.name}
          {current.status !== "planned" && (
            <span className="ml-1.5 text-[12px] font-normal text-[var(--text-quaternary)]">{current.status}</span>
          )}
        </span>
      ) : (
        <span className="text-[var(--text-tertiary)]">No sprint</span>
      )}
      {followsRoot && <span className="ml-1 text-[12px] font-normal text-[var(--text-quaternary)]">· follows {followsRoot}</span>}
    </>
  )
}

/** The menu body; `sprints` is undefined until the registry has loaded. */
function SprintMoveMenu({ current, sprints, onMove }: {
  current: WorkItemSprintRefWire | null
  sprints: SprintWire[] | undefined
  onMove: (sprint: string | null) => void
}) {
  return (
    <DropdownMenuContent align="start" className={MENU_CLASS}>
      <DropdownMenuItem className={ITEM_CLASS} onClick={() => onMove(null)}>
        No sprint<MenuCheck on={current === null} />
      </DropdownMenuItem>
      {(sprints ?? []).map((sprint) => (
        <DropdownMenuItem key={sprint.id} className={ITEM_CLASS} data-testid={`rail-sprint-${sprint.id}`} onClick={() => onMove(sprint.id)}>
          <span className="min-w-0 truncate">{sprint.name}</span>
          <span className="text-[11px] text-[var(--text-quaternary)]">{sprint.status}</span>
          <MenuCheck on={current?.id === sprint.id} />
        </DropdownMenuItem>
      ))}
      {sprints?.length === 0 && (
        <DropdownMenuLabel className="px-2.5 py-2 text-[length:var(--text-caption1)] font-normal text-[var(--text-tertiary)]">
          No open sprints. Create one from the board's Sprint filter.
        </DropdownMenuLabel>
      )}
    </DropdownMenuContent>
  )
}
