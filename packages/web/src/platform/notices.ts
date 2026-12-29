import { raiseNotice } from "@/lib/notices"
import { getPlatform } from "./platform"
import { dismissPhoneNotice } from "./phone-notices"

/** A block-start or daily-plan notification the gateway sent to this person's calendar (FR-037). */
export interface CalendarNotice {
  kind: string
  title: string
  body: string
  key: string
  at: string
}

/** Notices already shown in this page, so one the gateway sent twice (a reconnect) is shown once. */
const shown = new Set<string>()
const REMEMBERED = 200

/** Long enough to read a day's plan of ten lines. */
const READING_MS = 20_000

/**
 * Show a calendar notice: as a browser or installed-app notification where permission is given, else as a notice in
 * the app, so one that was asked for is never shown nowhere. In the mobile shell it is the notice in the app, and the phone's
 * own copy of it is taken down, so it is not shown twice.
 */
export async function presentCalendarNotice(notice: CalendarNotice): Promise<void> {
  const id = `${notice.kind}:${notice.key}`
  if (shown.has(id)) return
  shown.add(id)
  if (shown.size > REMEMBERED) shown.delete(shown.values().next().value as string)
  // The phone may have its own copy of this notice, set ahead: with the app open it is shown here, once.
  void dismissPhoneNotice(notice)
  const presented = await getPlatform().perform({ kind: "notifications.present", title: notice.title, body: notice.body })
    .catch(() => undefined)
  if (presented?.status === "performed") return
  raiseNotice({ title: notice.title, description: notice.body, dismissAfterMs: READING_MS })
}
