import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { createBlock, patchBlock } from "@/lib/calendar-api"
import { getTodoSchedule, patchTodoSchedule } from "@/lib/todo-schedule-api"
import { todoWriteScope } from "@/routes/todos/task-page/todo-write-queue"
import { movedSpan } from "../model"
import { refreshCalendar, writeError } from "../use-calendar"
import type { DragSpec, DropTarget } from "./drag"

/**
 * What a drop writes. Every one pins the block (FR-006): the gateway pins a moved block and one a person places.
 * A Todo placed with no estimate takes the block's length as a suggested one (User Story 2).
 */
export async function writeDrop(owner: string | undefined, zone: string, spec: DragSpec, target: DropTarget): Promise<void> {
  // Any write to a block pins it, so one let go where it was is left to the scheduler.
  if (isWhereItWas(spec.was, target)) return
  const { start, end } = movedSpan(target.day, target.minute, target.length, zone)
  if (spec.kind === "move") await patchBlock(spec.id, { start, end })
  else if (spec.kind === "resize") await patchBlock(spec.id, { end })
  else {
    await createBlock(owner, spec.todoId, start, end)
    await suggestEstimate(spec.todoId, target.length)
  }
}

const isWhereItWas = (was: DropTarget | undefined, target: DropTarget): boolean =>
  was !== undefined && was.day === target.day && was.minute === target.minute && was.length === target.length

async function suggestEstimate(todoId: string, minutes: number): Promise<void> {
  const view = await getTodoSchedule(todoId)
  if (view.estimateMin !== null) return
  await patchTodoSchedule(todoId, { estimateMin: minutes, estimateKind: "suggested", expectedVersion: view.version })
}

/** Runs a write in the Todo's own line, where the Todo is only known when the write is made. */
export function runForTodo(qc: QueryClient, todoId: string, job: () => Promise<unknown>): Promise<unknown> {
  return qc.getMutationCache().build(qc, { scope: todoWriteScope(todoId), mutationFn: job }).execute(undefined)
}

export function useDrop(owner: string | undefined, zone: string) {
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const drop = (spec: DragSpec, target: DropTarget) => {
    setError(null)
    void runForTodo(qc, spec.todoId, () => writeDrop(owner, zone, spec, target))
      .catch((cause: unknown) => setError(writeError(cause)))
      .finally(() => refreshCalendar(qc))
  }
  return { drop, error }
}
