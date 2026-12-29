/**
 * What wakes the ticker that fires scheduled dispatches (`gateway/dispatch-schedule-ticker.ts`). It sleeps until the
 * earliest one it knows of, so every write that can bring one nearer says so here: the arm, the start date and its
 * whole-day flag, and what a whole day's midnight is read from (the Todo's calendar, its person, their zone and the
 * instance's). It imports nothing, so the modules that own those can all call it.
 */

type ChangeListener = () => void;
const changeListeners = new Set<ChangeListener>();

/** The firing ticker listens here, so a change is looked at at once rather than at its next pass. */
export function onDispatchScheduleChanged(listener: ChangeListener): () => void {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

/** Tell the ticker the armed set changed. Deferred, so a write made inside a transaction is committed when the ticker looks. */
export function notifyDispatchScheduleChanged(): void {
  if (changeListeners.size === 0) return;
  setImmediate(() => { for (const listener of [...changeListeners]) listener(); });
}
