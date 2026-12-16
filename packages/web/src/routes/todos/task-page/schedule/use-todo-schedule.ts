import { useState } from "react"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError, type WorkItemDetailWire } from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { undoChange } from "@/lib/calendar-api"
import { getCalendarSchedules, getTodoSchedule, patchTodoSchedule, type SchedulePatchWire, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { invalidateTodoCaches } from "../../todo-edit-request"
import { latestTodoVersion, todoWriteScope } from "../todo-write-queue"
import { useReadsCalendar } from "./use-reads-calendar"

/** A Todo's scheduling fields, their calendar's schedules, and the one way to write them. */
export function useTodoSchedule(detail: WorkItemDetailWire, enabled: boolean) {
  const qc = useQueryClient()
  const { id, version } = detail.workItem
  const [error, setError] = useState<string | null>(null)
  // Keyed on the Todo's version, so an edit from anywhere reads the fields again.
  const view = useQuery({
    queryKey: ["work-item", id, "schedule", version],
    queryFn: () => getTodoSchedule(id),
    enabled,
    placeholderData: keepPreviousData,
  })
  const owner = view.data?.owner
  const schedules = useQuery({
    queryKey: ["calendar-schedules", owner],
    queryFn: () => getCalendarSchedules(owner!, new Date().toISOString().slice(0, 10)),
    enabled: useReadsCalendar(owner) && enabled,
    retry: false,
  })
  // What the last write took off the calendar, while one Undo can still put it back.
  const [undo, setUndo] = useState<{ changeId: string; text: string } | null>(null)
  const save = useMutation({
    scope: todoWriteScope(id),
    mutationFn: (patch: SchedulePatchWire) => patchTodoSchedule(id, { ...patch, expectedVersion: latestTodoVersion(qc, id, version!) }),
    onMutate: () => {
      setError(null)
      setUndo(null)
    },
    onSuccess: async (written: TodoScheduleWire, patch: SchedulePatchWire) => {
      if (written.changeId && (patch.removeFromCalendar || patch.autoSchedule === false)) {
        setUndo({ changeId: written.changeId, text: patch.removeFromCalendar ? "Taken off the calendar" : "Auto-schedule turned off" })
      }
      qc.setQueryData(["work-item", id, "schedule", written.version], written)
      qc.setQueryData<WorkItemDetailWire>(["work-item", id], (current) =>
        current ? { ...current, workItem: { ...current.workItem, version: written.version } } : current)
      await invalidateTodoCaches(qc, id)
    },
    onError: async (cause) => {
      setError(operatorSafeTodoError(cause, cause instanceof ApiError ? cause.message : "Couldn't save the schedule"))
      await invalidateTodoCaches(qc, id)
    },
  })
  const takeBack = useMutation({
    mutationFn: (changeId: string) => undoChange(changeId),
    onSuccess: async () => {
      setUndo(null)
      await Promise.all([invalidateTodoCaches(qc, id), qc.invalidateQueries({ queryKey: ["work-item", id, "schedule"] })])
    },
    onError: async (cause) => {
      setUndo(null)
      setError(operatorSafeTodoError(cause, cause instanceof ApiError ? cause.message : "Couldn't undo that"))
      await qc.invalidateQueries({ queryKey: ["work-item", id, "schedule"] })
    },
  })
  return {
    view: enabled ? view.data : undefined,
    /** Present while the last write can be taken back; the Planned line says what it was. */
    undo: undo && { text: undo.text, run: () => takeBack.mutate(undo.changeId), running: takeBack.isPending },
    /** Undefined until read, and where they may not be: another person's calendar answers 403. */
    schedules: schedules.data,
    save: save.mutate,
    saving: save.isPending,
    error: error ?? (enabled && view.isError ? "Couldn't load the scheduling fields" : null),
  }
}
