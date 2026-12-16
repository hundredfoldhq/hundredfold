import { createHash } from "node:crypto";
import { GRID_MIN, MINUTE_MS } from "../time.js";

/** An event's title and times: what the two sides are compared by. An all-day event's times are dates. */
export interface EventShape {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

const instant = (value: string, allDay: boolean): string => (allDay ? value : new Date(value).toISOString());

/** Google writes a time in whatever offset it likes; compared and stored, it is one instant. */
export function shapeOf(event: EventShape): EventShape {
  const { title, start, end, allDay } = event;
  return { title, start: instant(start, allDay), end: instant(end, allDay), allDay };
}

export const sameTitle = (a: EventShape, b: EventShape): boolean => a.title === b.title;

export const sameTime = (a: EventShape, b: EventShape): boolean =>
  a.allDay === b.allDay && a.start === b.start && a.end === b.end;

export const sameShape = (a: EventShape, b: EventShape): boolean => sameTitle(a, b) && sameTime(a, b);

/** `base` with the named side's title, or time, or both. */
export function merged(base: EventShape, other: EventShape, take: { title: boolean; time: boolean }): EventShape {
  const time = take.time ? other : base;
  return { title: take.title ? other.title : base.title, start: time.start, end: time.end, allDay: time.allDay };
}

const STEP_MS = GRID_MIN * MINUTE_MS;

/** A timed event's span on the calendar's 5-minute grid: moved to the nearest step, its length kept. */
export function onGrid(start: string, end: string): { start: string; end: string } {
  const from = Math.round(Date.parse(start) / STEP_MS) * STEP_MS;
  const length = Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / STEP_MS)) * STEP_MS;
  return { start: new Date(from).toISOString(), end: new Date(from + length).toISOString() };
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** The id Hundredfold gives its own event. Google's ids take `a` to `v` and digits. */
export const ownEventId = (owner: string, calendarId: string, kind: string, ref: string): string =>
  `hf${digest(JSON.stringify([owner, calendarId, kind, ref]))}`;

export const linkRef = (calendarId: string, eventId: string): string => JSON.stringify([calendarId, eventId]);

/** How an external event is named to the placer and to readers who may not know which calendar it is on. */
export const externalId = (calendarId: string, eventId: string): string => `gev_${digest(linkRef(calendarId, eventId))}`;
