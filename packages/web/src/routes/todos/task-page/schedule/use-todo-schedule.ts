import { useState } from "react"
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError, type WorkItemDetailWire } from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { undoChange } from "@/lib/calendar-api"
import { getCalendarSchedules, getTodoSchedule, patchTodoSchedule, type SchedulePatchWire, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { invalidateTodoCaches } from "../../todo-edit-request"
import { latestTodoVersion, todoWriteScope } from "../todo-write-queue"
import { useReadsCalendar } from "./use-reads-calendar"

/** What the last write took off the calendar, while one Undo can still put it back (plan call C63). */
function useTakenOff(id: string, setError: (message: string | null) => void) {
  const qc = useQueryClient()
  const [taken, setTaken] = useState<{ changeId: string; text: string } | null>(null)
  const takeBack = useMutation({
    mutationFn: (changeId: string) => undoChange(changeId),
    onSuccess: async () => {
      setTaken(null)
      await Promise.all([invalidateTodoCaches(qc, id), qc.invalidateQueries({ queryKey: ["work-item", id, "schedule"] })])
    },
    onError: async (cause) => {
      setTaken(null)
      setError(operatorSafeTodoError(cause, cause instanceof ApiError ? cause.message : "Couldn't undo that"))
      await qc.invalidateQueries({ queryKey: ["work-item", id, "schedule"] })
    },
  })
  return {
    /** Present while the last write can be taken back; the Planned line says what it was. */
    undo: taken && { text: taken.text, run: () => takeBack.mutate(taken.changeId), running: takeBack.isPending },
    forget: () => setTaken(null),
    remember(written: TodoScheduleWire, patch: SchedulePatchWire) {
      if (!written.changeId || !(patch.removeFromCalendar || patch.autoSchedule === false)) return
      setTaken({ changeId: written.changeId, text: patch.removeFromCalendar ? "Taken off the calendar" : "Auto-schedule turned off" })
    },
  }
}

/** The schedules a calendar has, by name: `owner`'s, or the reader's own when none is named. Undefined until read, and where they may not be. */
export function useCalendarSchedules(owner: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ["calendar-schedules", owner],
    queryFn: () => getCalendarSchedules(owner, new Date().toISOString().slice(0, 10)),
    enabled,
    retry: false,
  }).data
}

/** A Todo's scheduling fields, their calendar's schedules, and the one way to write them. */
export function useTodoSchedule(detail: WorkItemDetailWire, enabled: boolean) {
  const qc = useQueryClient()
  const { id, version } = detail.workItem
  const [error, setError] = useState<string | null>(null)
  const taken = useTakenOff(id, setError)
  // Keyed on the Todo's version, so an edit from anywhere reads the fields again.
  const view = useQuery({
    queryKey: ["work-item", id, "schedule", version],
    queryFn: () => getTodoSchedule(id),
    enabled,
    placeholderData: keepPreviousData,
  })
  const owner = view.data?.owner
  const schedules = useCalendarSchedules(owner, useReadsCalendar(owner) && enabled)
  const save = useMutation({
    scope: todoWriteScope(id),
    mutationFn: (patch: SchedulePatchWire) => patchTodoSchedule(id, { ...patch, expectedVersion: latestTodoVersion(qc, id, version!) }),
    onMutate: () => {
      setError(null)
      taken.forget()
    },
    onSuccess: async (written: TodoScheduleWire, patch: SchedulePatchWire) => {
      taken.remember(written, patch)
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
    /** The fields are on their way, and there is nothing of this Todo's to show until they come. */
    pending: enabled && view.isPending,
    undo: taken.undo,
    /** Undefined until read, and where they may not be: another person's calendar answers 403. */
    schedules,
    save: save.mutate,
    saving: save.isPending,
    error: error ?? (enabled && view.isError ? "Couldn't load the scheduling fields" : null),
  }
}
