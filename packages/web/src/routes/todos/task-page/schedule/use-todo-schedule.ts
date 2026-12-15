import { useState } from "react"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError, type WorkItemDetailWire } from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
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
  const save = useMutation({
    scope: todoWriteScope(id),
    mutationFn: (patch: SchedulePatchWire) => patchTodoSchedule(id, { ...patch, expectedVersion: latestTodoVersion(qc, id, version!) }),
    onMutate: () => setError(null),
    onSuccess: async (written: TodoScheduleWire) => {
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
  return {
    view: enabled ? view.data : undefined,
    /** Undefined until read, and where they may not be: another person's calendar answers 403. */
    schedules: schedules.data,
    save: save.mutate,
    saving: save.isPending,
    error: error ?? (enabled && view.isError ? "Couldn't load the scheduling fields" : null),
  }
}
