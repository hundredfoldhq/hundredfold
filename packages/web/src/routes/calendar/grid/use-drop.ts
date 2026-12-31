import { useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { createBlock, patchBlock } from "@/lib/calendar-api"
import { getTodoSchedule, patchTodoSchedule } from "@/lib/todo-schedule-api"
import { movedSpan } from "../model"
import { refreshCalendar, writeError } from "../use-calendar"
import { useMayOrderOn } from "../use-may-order"
import type { DragSpec, DropTarget } from "./drag"
import { tellMoved } from "./moved-notice"
import { runForTodo } from "./run-for-todo"

/**
 * What a drop writes. Every one pins the block (FR-006): the gateway pins a moved block and one a person places.
 * A Todo placed with no estimate takes the block's length as a suggested one (User Story 2).
 */
export async function writeDrop(owner: string | undefined, zone: string, spec: DragSpec, target: DropTarget): Promise<string | undefined> {
  // Any write to a block pins it, so one let go where it was is left to the scheduler.
  if (isWhereItWas(spec.was, target)) return
  const { start, end } = movedSpan(target.day, target.minute, target.length, zone)
  if (spec.kind === "move") return (await patchBlock(spec.id, { start, end }))?.changeId
  else if (spec.kind === "resize") return (await patchBlock(spec.id, { end }))?.changeId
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

export function useDrop(owner: string | undefined, zone: string) {
  const qc = useQueryClient()
  const mayUndo = useMayOrderOn()
  const [error, setError] = useState<string | null>(null)
  const drop = (spec: DragSpec, target: DropTarget) => {
    setError(null)
    void runForTodo(qc, spec.todoId, () => writeDrop(owner, zone, spec, target))
      .then((changeId) => {
        // Only a move or a resize is one there is a way back from.
        if (changeId && spec.kind !== "place") void tellMoved(qc, { owner, todoId: spec.todoId, blockId: spec.id, title: spec.title, day: target.day, changeId, mayUndo })
      })
      .catch((cause: unknown) => setError(writeError(cause)))
      .finally(() => refreshCalendar(qc))
  }
  return { drop, error }
}
