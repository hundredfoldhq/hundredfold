import type { OperationResult } from "./contracts"
import { getPlatform } from "./platform"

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

/**
 * Present a calendar notice through the platform: a browser or installed-app notification where permission is given,
 * and the phone's own notification in the mobile shell. Nothing is shown where the platform cannot present one.
 */
export function presentCalendarNotice(notice: CalendarNotice): Promise<OperationResult> {
  const id = `${notice.kind}:${notice.key}`
  if (shown.has(id)) return Promise.resolve({ status: "cancelled" })
  shown.add(id)
  if (shown.size > REMEMBERED) shown.delete(shown.values().next().value as string)
  return getPlatform().perform({ kind: "notifications.present", title: notice.title, body: notice.body })
}
