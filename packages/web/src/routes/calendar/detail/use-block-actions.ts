import { useQueryClient } from "@tanstack/react-query"
import { patchBlock, replanFromNow, skipOccurrence, type BlockWire } from "@/lib/calendar-api"
import { patchTodoSchedule, type TodoScheduleWire } from "@/lib/todo-schedule-api"
import { latestTodoVersion } from "@/routes/todos/task-page/todo-write-queue"
import { tellMoved } from "../grid/moved-notice"
import { markDone } from "../mark-done"
import { blockMinutes, blockToMark, movedSpan } from "../model"
import { useCalendarWrite } from "../use-calendar"
import { useMayOrderOn } from "../use-may-order"

/** Everything a person does to one block (FR-008), each in its Todo's line of writes. */
export function useBlockActions(block: BlockWire, owner: string | undefined, zone: string) {
  const qc = useQueryClient()
  const mayUndo = useMayOrderOn()
  const write = useCalendarWrite(block.todoId)
  const length = blockMinutes(block)
  const edit = (body: Parameters<typeof patchBlock>[1], onDone?: () => void) => write.run(() => patchBlock(block.id, body), onDone)
  return {
    pending: write.pending,
    error: write.error,
    length,
    markDone: () => {
      const target = blockToMark(block)
      if (target) write.run(() => markDone(write, target, block.title ?? "Busy"))
    },
    /** Counts one piece of the Todo's own minimum chunk as done; the rest stays scheduled. */
    markPart: (pieceMin: number) => edit({ doneMin: block.doneMin + pieceMin }),
    setPinned: (pinned: boolean) => edit({ pinned }),
    move: (day: string, minute: number, onDone: () => void) => write.run(async () => {
      const changeId = (await patchBlock(block.id, { start: movedSpan(day, minute, length, zone).start }))?.changeId
      // Told from the write and not from the card, which may be gone from the screen by the time it is known.
      if (changeId) void tellMoved(qc, { owner, todoId: block.todoId!, blockId: block.id, title: block.title ?? "Busy", day, changeId, mayUndo })
    }, onDone),
    replan: () => write.run(() => replanFromNow(owner)),
    /** Skip this occurrence of a repeating Todo (FR-046). */
    skip: () => write.run(() => skipOccurrence(block.todoId!)),
    setAuto: (view: TodoScheduleWire, autoSchedule: boolean) =>
      write.run(() => patchTodoSchedule(view.todoId, { autoSchedule, expectedVersion: latestTodoVersion(qc, view.todoId, view.version) })),
  }
}

export type BlockActions = ReturnType<typeof useBlockActions>
