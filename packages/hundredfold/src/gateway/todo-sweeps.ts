import { NOTE_NOBODY } from "../calendar/privacy/session-people.js";
import { startAvailabilityResumeSweep } from "../work-items/availability-resume.js";
import type { ApiContext } from "./api.js";
import { startDispatchScheduleTicker } from "./dispatch-schedule-ticker.js";
import { redispatchTodo } from "./todo-redispatch.js";
import { startTodoRecovery } from "./todo-recovery.js";

const AVAILABILITY_RESUME_REASON = "This is a restart: the previous attempt stopped on a provider quota or outage window that has since reopened.";

/** Availability resume plus bounded Todo recovery, both
 *  restarting stalled work through the Todo Dispatcher, and the clock that
 *  starts a Todo at the time its dispatch was scheduled for. */
export function startTodoSweeps(context: ApiContext): () => void {
  const stopResumes = startAvailabilityResumeSweep({
    rearm: (todoId) => redispatchTodo(todoId, context, AVAILABILITY_RESUME_REASON, NOTE_NOBODY),
    config: () => context.getConfig(),
  });
  const stopRecovery = startTodoRecovery(context);
  const stopScheduledDispatches = startDispatchScheduleTicker(context);
  return () => {
    stopResumes();
    stopRecovery();
    stopScheduledDispatches();
  };
}
