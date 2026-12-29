import { del, patch, post } from "./api"
import type { ExternalWire } from "./calendar-api"

/* What a person does with one event read from Google (specs/013-todo-calendar/contracts/calendar-api.md, "Google").
 * Nothing here changes the event in Google. */

/** The event as Google names it, which the gateway tells only those who may read the calendar's events. */
export interface EventRef {
  owner: string | undefined
  calendarId: string
  eventId: string
}

export const eventRef = (event: ExternalWire, owner: string | undefined): EventRef | null =>
  event.calendarId && event.eventId ? { owner, calendarId: event.calendarId, eventId: event.eventId } : null

function route({ owner, calendarId, eventId }: EventRef, tail = ""): string {
  const path = `/api/calendar/events/${encodeURIComponent(calendarId)}/${encodeURIComponent(eventId)}${tail}`
  return owner ? `${path}?${new URLSearchParams({ owner })}` : path
}

export const makeEventTodo = (ref: EventRef) => post<{ todoId: string }>(route(ref, "/todo"), {})
export const unlinkEventTodo = (ref: EventRef) => del<{ todoId: string; unlinked: true }>(route(ref, "/todo"))
export const setEventIgnored = (ref: EventRef, ignored: boolean) => patch<{ ignored: boolean }>(route(ref), { ignored })
