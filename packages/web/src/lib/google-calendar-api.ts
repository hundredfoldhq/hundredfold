import { get, patch, post } from "./api"

/* The Google routes and the calendar's own switch (specs/013-todo-calendar/contracts/calendar-api.md, "Google").
 * They answer only while the calendar is enabled, and the Google ones only to a person. */

export interface ReadCalendarWire {
  id: string
  name: string
  ignore?: boolean
}

export interface TodoRulesWire {
  calendars?: string[]
  titleTag?: string | null
  board?: string | null
}

export interface GoogleStatusWire {
  connected: boolean
  account?: string
  status: "ok" | "auth_expired" | "error" | null
  lastSyncAt: string | null
  lastError: string | null
  /** The account's calendars, without Hundredfold's own. Absent when Google cannot be asked. */
  calendars?: { id: string; name: string; primary: boolean; owned: boolean }[]
  readCalendars: ReadCalendarWire[]
  hideTitles: boolean
  todoRules: TodoRulesWire
  clientConfigured: boolean
}

export interface CalendarSettingsWire {
  owner: string
  enabled: boolean
}

export interface GoogleSettingsPatch {
  readCalendars?: { id: string; ignore?: boolean }[]
  hideTitles?: boolean
  todoRules?: TodoRulesWire
}

export const getCalendarSettings = () => get<CalendarSettingsWire>("/api/calendar/settings")
export const enableCalendar = () => patch<CalendarSettingsWire>("/api/calendar/settings", { enabled: true })
export const disableCalendar = () => patch<CalendarSettingsWire>("/api/calendar/settings", { enabled: false })

export const getGoogleStatus = () => get<GoogleStatusWire>("/api/calendar/google/status")
export const startGoogle = () => post<{ authUrl: string; state: string }>("/api/calendar/google/start", {})
export const finishGoogle = (state: string, redirectedUrl: string) =>
  post<{ connected: true; account: string }>("/api/calendar/google/finish", { state, redirectedUrl })
export const patchGoogle = (body: GoogleSettingsPatch) => patch<unknown>("/api/calendar/google", body)
export const syncGoogle = () => post<{ syncing: true }>("/api/calendar/google/sync", {})
export const disconnectGoogle = (deleteCalendar: boolean) =>
  post<{ connected: false }>("/api/calendar/google/disconnect", { deleteCalendar })
