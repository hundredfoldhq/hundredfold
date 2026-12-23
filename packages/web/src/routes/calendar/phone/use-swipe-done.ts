import { markDone, told } from "../mark-done"
import type { Markable } from "../model"
import { useCalendarWrite } from "../use-calendar"

/** Mark done from a swipe: the same write as the sheet's, in its Todo's line. `target` is null where Mark done is not offered. */
export function useSwipeDone(todoId: string | undefined, target: Markable | null, title: string) {
  const write = useCalendarWrite(todoId)
  const run = () => {
    if (target) write.run(() => told(markDone(write, target, title), `Couldn't mark done: ${title}`))
  }
  return { run, pending: write.pending }
}
