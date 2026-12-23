import { useState } from "react"
import type { BoardCardMenuOptions } from "../board/card-menu"
import { useSubTaskMenu } from "./use-subtask-menu"
import { ChevronDown, Layers, Plus, Repeat } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import type { Employee, WorkItemStatusWire, WorkItemTreeNodeWire } from "@/lib/api"
import { PendingSubTaskRow, SubTaskRow } from "./subtask-row"
import { PENDING_SUBTASK_PREFIX } from "./use-subtask-mutations"
import type { OpenTodoFromClick } from "./task-frame"
import { useTodoCapabilities } from "@/hooks/use-todo-capabilities"
import { SUB_BOARD_PRELOAD } from "../board/sub-board-dialog-lazy"
import { useOpenTodoBoardTab } from "@/components/chat/file-open-context"
import { useMember } from "@/hooks/use-principal"
import type { RepeatingSubTodos } from "./repeating-subtodos"

/* Todos v2 slice 6 — the task page's sub-tasks section (design-doc §7.2.8,
 * mock task-detail.html). The group takes Linear's shape: the header
 * is a disclosure carrying the subtree count and the `+`, and the `+` opens an
 * inline field at the BOTTOM of the list rather than a dialog. The header
 * survives an empty list, so `+` stays reachable on a Todo with no children.
 * Depth cap: no `+` and no field at depth 3 — the caption explains instead. */

const DEPTH_CAP = 3

/** Closed/total over ALL descendants (self excluded) — the roll-up numbers. */
function subtreeCounts(node: WorkItemTreeNodeWire | undefined): { total: number; done: number } {
  let total = 0
  let done = 0
  const walk = (children: WorkItemTreeNodeWire[]) => {
    for (const child of children) {
      total += 1
      if (child.status === "done" || child.status === "cancelled") done += 1
      walk(child.children ?? [])
    }
  }
  walk(node?.children ?? [])
  return { total, done }
}

export function SubTasksSection({
  node,
  parentDepth,
  employees,
  mobile,
  onOpenChild,
  onChildStatus,
  onChildAssign,
  onAddSubTask,
  onViewBoard,
  dispatch,
  dispatchLater,
  repeating,
}: {
  node: WorkItemTreeNodeWire | undefined
  parentDepth: number
  employees: Employee[]
  byName: Map<string, Employee>
  mobile: boolean
  onOpenChild: OpenTodoFromClick
  onChildStatus: (childId: string, status: WorkItemStatusWire, cascade?: boolean) => void
  onChildAssign: (childId: string, assignee: string) => void
  onAddSubTask: (title: string) => void
  /** Opens the sub-Todos as a board (a layout tab, or a member's own page), which the page asks for (task-page.tsx), so a link can open it too. */
  onViewBoard: () => void
  /** Dispatches a sub-task from its right-click menu, as the board's card menu does. Absent = no Dispatch row. */
  dispatch?: BoardCardMenuOptions["dispatch"]
  /** Schedules a sub-task's dispatch from the same menu. Absent = no Dispatch later row. */
  dispatchLater?: BoardCardMenuOptions["dispatchLater"]
  /** The repeats that make sub-Todos of this Todo, and the way to add one (calendar on only): see `useRepeatingSubTodos`. */
  repeating?: RepeatingSubTodos
}) {
  const children = node?.children ?? []
  // Counts cover the whole SUBTREE (the board's 2/5 roll-up counts descendants
  // too); the rows list direct children — deeper levels wear "N sub" badges.
  const { total, done } = subtreeCounts(node)
  const atCap = parentDepth >= DEPTH_CAP
  const { create: canCreate } = useTodoCapabilities()
  // The board opens as a tab of the chat layout, never a pop-up; a board member's app has no layout to hold one, so it opens as a page of its own.
  const tabHost = useOpenTodoBoardTab() !== null
  const isMember = useMember() !== null
  const canOpenBoard = tabHost || isMember
  const [expanded, setExpanded] = useState(true)
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState("")
  const [openFor, setOpenFor] = useState<{ id: string; kind: "status" | "assign" } | null>(null)
  const subTaskMenu = useSubTaskMenu({ rows: children, onOpenChild, onChildStatus, dispatch, dispatchLater })

  // At the cap an empty group can offer nothing at all, so it stays out of the
  // document entirely rather than heading a list nobody can add to.
  if (children.length === 0 && !repeating?.rows && (atCap || !canCreate)) return null

  const closeField = () => {
    setTitle("")
    setAdding(false)
  }
  /** Creates when there is something to create, and says whether it did — the
   *  field stays open after Enter so the next sub-task can follow straight on. */
  const create = () => {
    const text = title.trim()
    if (!text) return false
    setTitle("")
    onAddSubTask(text)
    return true
  }

  return (
    <section data-testid="task-subtasks">
      <div className="mb-3 mt-8 flex min-h-[34px] items-center gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          data-testid="subtasks-toggle"
          onClick={() => {
            if (expanded) closeField()
            setExpanded(!expanded)
          }}
          className="focus-outline -ml-1.5 flex min-h-[34px] min-w-0 items-center gap-2 rounded-[var(--radius-sm)] px-1.5 text-left text-[11px] font-semibold uppercase tracking-[.15em] text-[var(--text-secondary)] outline-none"
          style={{ fontFamily: "var(--font-code)" }}
        >
          <ChevronDown
            size={13}
            aria-hidden
            className={`flex-none text-[var(--text-quaternary)] transition-transform duration-150 ${expanded ? "" : "-rotate-90"}`}
          />
          Sub-tasks
          <span
            data-testid="subtasks-count"
            className="font-normal tabular-nums tracking-[.02em] text-[var(--text-tertiary)]"
          >
            {total}
          </span>
          {done > 0 && (
            <span
              data-testid="subtasks-done"
              className="ml-1 font-normal normal-case tracking-[.02em] text-[var(--text-quaternary)]"
            >
              {done} of {total} done
            </span>
          )}
        </button>
        {children.length > 0 && node && canOpenBoard && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="subtasks-view-board"
            aria-label="View sub-tasks as a board"
            onClick={onViewBoard}
            {...SUB_BOARD_PRELOAD}
            className="ml-auto h-8 flex-none gap-1.5 rounded-full px-3 text-[12px] font-medium text-[var(--text-tertiary)]"
          >
            <Layers size={14} aria-hidden />
            View as board
          </Button>
        )}
        {!atCap && canCreate && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Add sub-task"
            data-testid="subtask-add"
            onClick={() => {
              setExpanded(true)
              setAdding(true)
            }}
            className="size-9 flex-none rounded-full text-[var(--text-quaternary)]"
          >
            <Plus size={15} aria-hidden />
          </Button>
        )}
        {!atCap && canCreate && repeating && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Add a repeating sub-Todo"
            title="Add a repeating sub-Todo"
            data-testid="subtask-add-repeat"
            onClick={repeating.onAdd}
            className="size-9 flex-none rounded-full text-[var(--text-quaternary)]"
          >
            <Repeat size={15} aria-hidden />
          </Button>
        )}
      </div>

      {expanded && (
        <>
          {total > 0 && (
            <div className="mb-2 flex items-center gap-2.5">
              <span className="h-[3px] w-full max-w-[220px] overflow-hidden rounded-[2px] bg-[var(--fill-secondary)]" aria-hidden>
                <span
                  className="block h-full rounded-[2px] bg-[var(--system-green)] transition-[width] duration-300"
                  style={{ width: `${Math.round((done / total) * 100)}%` }}
                  data-testid="subtasks-progress"
                />
              </span>
            </div>
          )}
          <div
            ref={subTaskMenu.listRef}
            data-testid="subtask-list"
            onContextMenu={subTaskMenu.onContextMenu}
            onKeyDown={subTaskMenu.onKeyDown}
          >
            {repeating?.rows}
            {children.map((child) =>
              child.id.startsWith(PENDING_SUBTASK_PREFIX) ? (
                <PendingSubTaskRow key={child.id} title={child.title} />
              ) : (
                <SubTaskRow
                  key={child.id}
                  child={child}
                  employees={employees}
                  mobile={mobile}
                  picking={openFor?.id === child.id ? openFor.kind : null}
                  onPick={(kind) => setOpenFor(kind ? { id: child.id, kind } : null)}
                  onOpenChild={onOpenChild}
                  onChildStatus={onChildStatus}
                  onChildAssign={onChildAssign}
                />
              ),
            )}
            {adding && (
              <div
                data-testid="subtask-add-row"
                className="-mx-2.5 flex min-h-9 items-center px-2.5 py-[5px] motion-safe:animate-capture-step-in"
              >
                <Plus size={12} aria-hidden className="mr-4 flex-none text-[var(--text-quaternary)]" />
                <input
                  autoFocus
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !create()) closeField()
                    if (e.key === "Escape") closeField()
                  }}
                  onBlur={() => {
                    create()
                    closeField()
                  }}
                  placeholder="Sub-task title"
                  aria-label="New sub-task title"
                  data-testid="subtask-add-input"
                  className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)]"
                />
              </div>
            )}
          </div>
          {atCap && (
            <p className="py-1 text-[12px] text-[var(--text-quaternary)]" data-testid="subtask-depth-cap">
              Deepest level — sub-tasks nest three levels.
            </p>
          )}
        </>
      )}
      {subTaskMenu.menu}
    </section>
  )
}
