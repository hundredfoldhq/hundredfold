import { json } from "../gateway/route-helpers.js";
import { CalendarError, ownerFor, type CalendarRequest, type CalendarRoute } from "./request.js";

/**
 * What the phone is to hold for its owner (C77): `GET /api/calendar/notices/upcoming?owner=`, the next two days of
 * block-start and daily-plan notices, worded as the in-app notice is and no more, each with when it falls due.
 * A person asks for their own calendar's; an agent session never does, as no notice goes to anyone but its owner.
 */

function upcoming(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  if (caller.kind !== "person") throw new CalendarError(403, "calendar_forbidden", "Notices are for the person whose calendar it is");
  const owner = ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return;
  const notices = r.deps.notices();
  const asked = notices?.asksForNotices(owner) ?? false;
  json(r.res, { owner, asked, notices: asked ? notices!.upcoming(owner) : [] });
}

export const NOTICE_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/notices/upcoming", run: upcoming },
];
