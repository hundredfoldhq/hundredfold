import { ApiError } from "@/lib/api"
import { patchBlock, undoChange, type PatchedBlockWire } from "@/lib/calendar-api"
import { raiseNotice } from "@/lib/notices"
import { BoardMoveCancelled } from "@/lib/private-board-move-confirm"
import type { Markable } from "./model"
import { writeError, type useCalendarWrite } from "./use-calendar"

/** Long enough to notice the wrong card was marked, or that the rest of the day moved up, and reach for Undo. */
const UNDO_MS = 8_000

/** The write, with a refusal said in a notice: the card that asked may have left the list by the time it is known. */
export const told = (write: Promise<unknown>, title: string) => write.catch((cause: unknown) => {
  if (!(cause instanceof BoardMoveCancelled)) raiseNotice({ title, description: writeError(cause), level: "error" })
  throw cause
})

/**
 * Take the mark back as the calendar's own undo does: the block has its time again, and the work that moved up into it goes back.
 * Where the block has changed since there is no such way back, and only what was counted is put as it was before. One the mark took off
 * the calendar has nothing to put that on, so the reason is told instead; so it is for one that closed its Todo, which putting the count
 * back would leave done.
 */
async function unmark({ blockId, doneMin }: Markable, { changeId, removed, todoClosed }: PatchedBlockWire): Promise<unknown> {
  if (!changeId) return patchBlock(blockId, { doneMin })
  try {
    return await undoChange(changeId)
  } catch (cause) {
    if (!removed && !todoClosed && cause instanceof ApiError && cause.status === 409) return patchBlock(blockId, { doneMin })
    throw cause
  }
}

/**
 * Mark done, the same write from a block's sheet, an event's and a swipe, told in a notice with the way back. The notice is raised by
 * the write itself and not by the card, which a done block can take out of the list it was in.
 */
export async function markDone(write: ReturnType<typeof useCalendarWrite>, target: Markable, title: string): Promise<void> {
  const marked = (await patchBlock(target.blockId, { doneMin: target.length })) ?? {}
  const undo = () => write.run(() => told(unmark(target, marked), `Couldn't undo: ${title}`))
  const description = marked.todoClosed ? "Its Todo is done too" : marked.todoKept && `Its Todo stays open: ${marked.todoKept}`
  raiseNotice({ title: `Marked done: ${title}`, ...(description ? { description } : {}), action: { label: "Undo", run: undo }, dismissAfterMs: UNDO_MS })
}
