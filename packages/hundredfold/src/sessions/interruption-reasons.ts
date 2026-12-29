/** Error text stamped on a turn cut short by a newer message in the same session. */
export const USER_MESSAGE_INTERRUPTION_REASON = "Interrupted: new message received";
/** The operator's stop button (POST /api/sessions/:id/stop). */
export const USER_STOP_INTERRUPTION_REASON = "Interrupted by user";
/** A session reset (POST /api/sessions/:id/reset, or `/new`). */
export const SESSION_RESET_INTERRUPTION_REASON = "Interrupted: session reset";
