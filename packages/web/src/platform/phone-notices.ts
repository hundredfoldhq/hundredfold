import { nativeBridge, type NativePhoneNotices } from "./native-bridge"

/**
 * Calendar notices on the phone (FR-037, C77). The gateway says which notices are coming (`/api/calendar/notices/upcoming`),
 * worded as the in-app ones are; this sets each on the phone for its time, so it arrives with the app in the background.
 * Nothing is sent to a service. What the phone holds is replaced whenever the app next reads the calendar: a block moved
 * or removed while the app was closed is shown at its old time until then.
 */

export interface UpcomingNoticeWire {
  kind: string
  title: string
  body: string
  key: string
  at: string
  dueAt: string
}

export interface UpcomingNoticesWire {
  owner: string
  /** Whether the person has asked for any notice at all (block starts or the daily plan), on a calendar that is on. */
  asked: boolean
  notices: UpcomingNoticeWire[]
}

export const PHONE_NOTICE_CHANNEL = "calendar-notices"
/** Where a tap on a notification goes. */
export const PHONE_NOTICE_PATH = "/calendar"

/** The notification plugin's `Visibility.Private`: on a locked phone the notice shows that the app has one, not what it says. */
const LOCK_SCREEN_PRIVATE = 0
/** `Importance.Default`. */
const IMPORTANCE_DEFAULT = 3

export const phoneNotices = (): NativePhoneNotices | undefined => nativeBridge()?.phoneNotices

/** The same for the same notice: what the phone is told is a number. */
export function phoneNoticeId(notice: Pick<UpcomingNoticeWire, "kind" | "key">): number {
  let hash = 2166136261
  for (const char of `${notice.kind}:${notice.key}`) {
    hash ^= char.codePointAt(0)!
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) & 0x7fffffff
}

/** The numbers the app has set, kept here because the phone's own list of what is pending does not always show them (seen on Android). */
const HELD_KEY = "hundredfold.phone-notice-ids"

function heldIds(): number[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(HELD_KEY) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id): id is number => Number.isInteger(id)) : []
  } catch {
    return []
  }
}

function keepIds(ids: number[]): void {
  try {
    globalThis.localStorage?.setItem(HELD_KEY, JSON.stringify(ids))
  } catch {
    // Nothing to keep them in: the phone's own list is then all there is.
  }
}

/** Everything the app scheduled, taken back: sign-out, unpairing, or notices turned off. */
export async function cancelPhoneNotices(bridge: NativePhoneNotices | undefined = phoneNotices()): Promise<void> {
  if (!bridge) return
  const pending = await bridge.pending().catch(() => [])
  const ids = [...new Set([...pending.map(({ id }) => id), ...heldIds()])]
  await bridge.cancel(ids).catch(() => undefined)
  keepIds([])
}

/** A notice that has just been shown in the app is taken off the phone, so it is not shown twice. */
export async function dismissPhoneNotice(notice: Pick<UpcomingNoticeWire, "kind" | "key">): Promise<void> {
  const bridge = phoneNotices()
  if (!bridge) return
  const id = phoneNoticeId(notice)
  await bridge.cancel([id]).catch(() => undefined)
  await bridge.removeShown([id]).catch(() => undefined)
}

export type PhoneNoticeOutcome = "scheduled" | "off" | "refused"

let queue: Promise<unknown> = Promise.resolve()

/**
 * Make the phone hold exactly these notices. Asks the phone's permission only when the person has turned notices on and
 * it has not been answered; with it refused, nothing is held and `refused` says so.
 */
export function syncPhoneNotices(bridge: NativePhoneNotices, wire: Pick<UpcomingNoticesWire, "asked" | "notices">, now = Date.now()): Promise<PhoneNoticeOutcome> {
  // One at a time: two reads that overlap must not each take back what the other has just set.
  const run = queue.then(() => replace(bridge, wire, now))
  queue = run.catch(() => undefined)
  return run
}

async function replace(bridge: NativePhoneNotices, wire: Pick<UpcomingNoticesWire, "asked" | "notices">, now: number): Promise<PhoneNoticeOutcome> {
  if (!wire.asked) {
    await cancelPhoneNotices(bridge)
    return "off"
  }
  let permission = await bridge.permission()
  if (permission === "prompt") permission = await bridge.requestPermission()
  if (permission !== "granted") {
    await cancelPhoneNotices(bridge)
    return "refused"
  }
  await bridge.createChannel({
    id: PHONE_NOTICE_CHANNEL, name: "Calendar", description: "When a block starts, and the day's plan",
    importance: IMPORTANCE_DEFAULT, visibility: LOCK_SCREEN_PRIVATE,
  })
  await cancelPhoneNotices(bridge)
  const set: number[] = []
  for (const notice of wire.notices) {
    if (Date.parse(notice.dueAt) <= now) continue
    set.push(phoneNoticeId(notice))
    keepIds(set)
    await bridge.schedule({
      id: phoneNoticeId(notice), channelId: PHONE_NOTICE_CHANNEL, title: notice.title, body: notice.body,
      schedule: { at: { date: notice.dueAt, repeating: false, allowWhileIdle: true } },
      extra: { path: PHONE_NOTICE_PATH }, autoCancel: true,
    })
  }
  return "scheduled"
}
