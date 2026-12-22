import { patchBlock } from "@/lib/calendar-api"
import { raiseNotice } from "@/lib/notices"
import { BoardMoveCancelled } from "@/lib/private-board-move-confirm"
import type { Markable } from "../model"
import { useCalendarWrite, writeError } from "../use-calendar"

/** Long enough to notice a card was swiped by mistake and reach for Undo. */
const UNDO_MS = 8_000

/** The write, with a refusal said in a notice: the card that asked may have left the list by the time it is known. */
const told = (write: Promise<unknown>, title: string) => write.catch((cause: unknown) => {
  if (!(cause instanceof BoardMoveCancelled)) raiseNotice({ title, description: writeError(cause), level: "error" })
  throw cause
})

/**
 * Mark done from a swipe: the same write as the sheet's Mark done, in its Todo's line, told in a notice with the way back,
 * which puts back what was counted before. The notice is raised by the write itself and not by the card, which a done block can
 * take out of the list it was in (today's ended ones fold away). `target` is null where Mark done is not offered.
 */
export function useSwipeDone(todoId: string | undefined, target: Markable | null, title: string) {
  const write = useCalendarWrite(todoId)
  const run = () => {
    if (!target) return
    const { blockId, doneMin: before, length } = target
    const count = (doneMin: number) => patchBlock(blockId, { doneMin })
    const undo = () => write.run(() => told(count(before), `Couldn't undo: ${title}`))
    write.run(async () => {
      await told(count(length), `Couldn't mark done: ${title}`)
      raiseNotice({ title: `Marked done: ${title}`, action: { label: "Undo", run: undo }, dismissAfterMs: UNDO_MS })
    })
  }
  return { run, pending: write.pending }
}
