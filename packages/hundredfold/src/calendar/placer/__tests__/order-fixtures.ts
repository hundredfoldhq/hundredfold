/** Orders for placer snapshots. */

import { buildCalendar } from "../free.js"
import { runPass } from "../pass.js"
import type { PlaceMode, PlacerOrder, PlacerSnapshot } from "../types.js"
import { toMin } from "../../time.js"
import { MONDAY_8AM } from "./fixtures.js"

/** `later` must come after the one Todo `earlier`; give `{ must: false }` for "Comes after". */
export function after(later: string, earlier: string, parts: Partial<PlacerOrder> = {}): PlacerOrder {
  return { later, earlier, members: [earlier], must: true, ...parts }
}

/** How often the calendar is placed to keep its orders, for one pass of the given kind. */
export function roundsOf(input: PlacerSnapshot, mode: PlaceMode = "repair", now = MONDAY_8AM): number {
  const calendar = buildCalendar(input, toMin(now))
  return runPass(calendar, { mode, urgent: new Set(), until: () => calendar.horizonEnd }).rounds
}
