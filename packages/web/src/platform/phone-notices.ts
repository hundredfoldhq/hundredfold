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

/**
 * Which run of the session the phone's notices belong to. Ending it (sign-out, unpairing, a lost session, another
 * gateway) moves it on at once; a read begun in an earlier one is refused when it comes back, so it can never set
 * what the end took back. A read that begins after someone signs in again carries the new number and is not.
 */
let epoch = 0
export const phoneNoticeEpoch = (): number => epoch

async function clearAll(bridge: NativePhoneNotices): Promise<void> {
  const pending = await bridge.pending().catch(() => [])
  const ids = [...new Set([...pending.map(({ id }) => id), ...heldIds()])]
  await bridge.cancel(ids).catch(() => undefined)
  keepIds([])
}

/**
 * Everything the app scheduled, taken back because the session is over (sign-out, unpairing, another gateway, a
 * session lost) or notices are off. It stops a replacement under way and refuses any read begun before it.
 */
export function cancelPhoneNotices(bridge: NativePhoneNotices | undefined = phoneNotices()): Promise<void> {
  epoch += 1
  if (!bridge) return Promise.resolve()
  return enqueue(() => clearAll(bridge))
}

/** As above, for a caller that must go on whatever the phone does: a phone that does not answer is not waited on past a moment. */
export function endPhoneNotices(bridge: NativePhoneNotices | undefined = phoneNotices()): Promise<unknown> {
  return Promise.race([cancelPhoneNotices(bridge).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1500))])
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

/** One at a time: two changes that overlap must not each take back what the other has just set. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job)
  queue = run.catch(() => undefined)
  return run
}

/**
 * Make the phone hold exactly these notices. Asks the phone's permission only when the person has turned notices on and
 * it has not been answered; with it refused, nothing is held and `refused` says so.
 */
export function syncPhoneNotices(
  bridge: NativePhoneNotices, wire: Pick<UpcomingNoticesWire, "asked" | "notices">, now = Date.now(), readIn = epoch,
): Promise<PhoneNoticeOutcome> {
  return enqueue(() => replace(bridge, wire, now, readIn))
}

async function replace(bridge: NativePhoneNotices, wire: Pick<UpcomingNoticesWire, "asked" | "notices">, now: number, readIn: number): Promise<PhoneNoticeOutcome> {
  // `readIn` is the session the read was made in: if it has ended since, what it says is not for this phone any more.
  const over = () => readIn !== epoch
  if (over()) return "off"
  if (!wire.asked) {
    await clearAll(bridge)
    return "off"
  }
  let permission = await bridge.permission()
  if (permission === "prompt") permission = await bridge.requestPermission()
  if (over()) return "off"
  if (permission !== "granted") {
    await clearAll(bridge)
    return "refused"
  }
  await bridge.createChannel({
    id: PHONE_NOTICE_CHANNEL, name: "Calendar", description: "When a block starts, and the day's plan",
    importance: IMPORTANCE_DEFAULT, visibility: LOCK_SCREEN_PRIVATE,
  })
  if (over()) return "off"
  await clearAll(bridge)
  const set: number[] = []
  for (const notice of wire.notices) {
    // Checked before each one: a sign-out in the middle stops here, and its own clearing comes next in the line.
    if (over()) return "off"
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
