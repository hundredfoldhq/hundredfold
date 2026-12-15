import { onCalendarChanges } from "../calendar/changes.js";
import type { GatewayEmit } from "../shared/gateway-events.js";

/**
 * The calendar's live updates (contracts/calendar-api.md, "Realtime"): one `company:changed` per committed change
 * set, naming the calendar and the kind of thing that changed, never a title. Which sockets hear it is decided where
 * they are written to (calendar/privacy/feed.ts and accounts/member-sockets.ts).
 */
export function startCalendarRealtime(emit: GatewayEmit, enabled: () => boolean): () => void {
  return onCalendarChanges(({ owner, changes }) => {
    if (!enabled()) return;
    const kinds = new Set(changes.map((change) => change.entity));
    emit("company:changed", { entity: "calendar", owner, kind: kinds.size === 1 ? changes[0].entity : "mixed" });
  });
}
