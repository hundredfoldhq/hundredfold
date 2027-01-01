import { onCalendarChanges } from "../calendar/changes.js";
import type { GoogleSync } from "../calendar/google/sync.js";
import { isSeriesId } from "../calendar/orders/rows.js";
import { onOrderEnds } from "../calendar/orders/store.js";
import { onOperatorAccountApplied } from "../calendar/operator-account.js";
import type { CalendarRuns } from "../calendar/runs/service.js";
import { readSeries } from "../calendar/series.js";
import { initDb } from "../shared/db.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { getWorkItem } from "../work-items/store.js";

/**
 * The calendar's live updates (contracts/calendar-api.md, "Realtime"): one `company:changed` per committed change
 * set, naming the calendar and the kind of thing that changed, never a title. A sync that brings changes in from Google
 * writes no change set, so it is told too, as kind `external`; and so are a run that started or closed (`run`) a
 * sync that went through or failed (`sync`), which may change nothing on it, and a change of which account is the
 * operator's (`account`), which moves Todos between two calendars. Which sockets hear it is decided where
 * they are written to (calendar/privacy/feed.ts and accounts/member-sockets.ts).
 */
export function startCalendarRealtime(
  emit: GatewayEmit, enabled: () => boolean, google: Pick<GoogleSync, "onExternalChanges" | "onSynced">,
  runs: Pick<CalendarRuns, "onRuns">,
): () => void {
  const tell = (owner: string, kind: string): void => {
    if (enabled()) emit("company:changed", { entity: "calendar", owner, kind });
  };
  const stopChanges = onCalendarChanges(({ owner, changes }) => {
    const kinds = new Set(changes.map((change) => change.entity));
    tell(owner, kinds.size === 1 ? changes[0].entity : "mixed");
  });
  // The later end of an order is told by its own change; the earlier one by id alone, as a change to its schedule is.
  const tellEnd = (id: string): void => {
    if (isSeriesId(id)) {
      const series = readSeries(initDb(), id);
      if (series) tell(series.owner, "series");
      return;
    }
    const item = getWorkItem(id);
    if (item && enabled()) emit("company:changed", { entity: "todo", action: "metadata-updated", id, version: item.version });
  };
  const stops = [
    stopChanges,
    onOrderEnds((earlier) => earlier.forEach(tellEnd)),
    google.onExternalChanges((owner) => tell(owner, "external")),
    google.onSynced((owner) => tell(owner, "sync")),
    runs.onRuns((owner) => tell(owner, "run")),
    // Which account is the operator's moved Todos between two calendars, and may have turned one off.
    onOperatorAccountApplied((owners) => owners.forEach((owner) => tell(owner, "account"))),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
