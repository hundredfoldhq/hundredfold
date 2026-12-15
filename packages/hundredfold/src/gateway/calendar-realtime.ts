import { onCalendarChanges } from "../calendar/changes.js";
import type { GoogleSync } from "../calendar/google/sync.js";
import type { GatewayEmit } from "../shared/gateway-events.js";

/**
 * The calendar's live updates (contracts/calendar-api.md, "Realtime"): one `company:changed` per committed change
 * set, naming the calendar and the kind of thing that changed, never a title. A sync that brings changes in from Google
 * writes no change set, so it is told too, as kind `external`. Which sockets hear it is decided where
 * they are written to (calendar/privacy/feed.ts and accounts/member-sockets.ts).
 */
export function startCalendarRealtime(
  emit: GatewayEmit, enabled: () => boolean, google: Pick<GoogleSync, "onExternalChanges">,
): () => void {
  const tell = (owner: string, kind: string): void => {
    if (enabled()) emit("company:changed", { entity: "calendar", owner, kind });
  };
  const stopChanges = onCalendarChanges(({ owner, changes }) => {
    const kinds = new Set(changes.map((change) => change.entity));
    tell(owner, kinds.size === 1 ? changes[0].entity : "mixed");
  });
  const stopExternal = google.onExternalChanges((owner) => tell(owner, "external"));
  return () => {
    stopChanges();
    stopExternal();
  };
}
