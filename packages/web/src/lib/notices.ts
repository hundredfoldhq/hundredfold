/**
 * How the app tells the person about something that has just happened: a Todo
 * moved, a link copied, a write refused. Which kind of message a thing should be
 * (this, a banner, a line beside a field) is in `docs/internals/notifications.md`.
 * The surface (`components/ui/notices.tsx`, mounted once for every route)
 * registers here as it mounts, mirroring `apps/sdk/host-bridge.ts`: the
 * callers are event handlers and promise rejections, not renders, so a
 * module-level registration is how they reach it.
 *
 * Custom apps reach the same surface through `host.notify`, which keeps its
 * own seam in the SDK; the surface registers on both and tags where each came
 * from, so an app in a loop can crowd out other apps' notices but never one of
 * the dashboard's.
 */

/** What a message is about, shared by the notice stack, `Banner` and `InlineMessage`. */
export type NoticeLevel = "info" | "success" | "warning" | "error"

export interface AppNotice {
  title: string
  description?: string
  level?: NoticeLevel
  /** Names what the notice is about. A later one with the same key takes its place, and `dismissNotice` takes it back. */
  key?: string
  /** How long it stays, when it is too long to read in the usual few seconds. One with an action already stays longer. */
  dismissAfterMs?: number
  /** One thing to do about it, such as taking it back. Pressing it also dismisses the notice. */
  action?: { label: string; run: () => void }
  /** Runs when the person closes it, rather than when its time runs out. */
  onDismiss?: () => void
}

/** The surface receives the notice with its level already resolved. */
export type NoticeSink = (notice: AppNotice & { level: NoticeLevel }) => void

let sink: { show: NoticeSink; dismiss?: (key: string) => void } | null = null

/** The notice kept for whichever surface is on screen, and when its time is up once one has shown it. */
let held: { notice: AppNotice; ms: number; until?: number } | null = null

function showHeld(): void {
  if (!sink || !held) return
  const kept = held
  kept.until ??= Date.now() + kept.ms
  const left = kept.until - Date.now()
  if (left <= 0) {
    held = null
    return
  }
  sink.show({
    ...kept.notice,
    level: kept.notice.level ?? "info",
    dismissAfterMs: left,
    onDismiss: () => {
      if (held === kept) held = null
    },
  })
}

/**
 * For a notice that must outlast the surface showing it, or that is raised before there is one: the native app's
 * pairing screen gives way to the app, and each has its own surface. Whichever is on screen shows it until `ms`
 * after the first one did, or until the person closes it. A later one replaces it.
 */
export function holdNotice(notice: AppNotice, ms: number): void {
  held = { notice: { ...notice, key: "held" }, ms }
  showHeld()
}

/** Returns the way to unregister, which does nothing if another surface has registered since. */
export function registerNoticeSink(show: NoticeSink, dismiss?: (key: string) => void): () => void {
  const surface = { show, dismiss }
  sink = surface
  showHeld()
  return () => {
    if (sink === surface) sink = null
  }
}

/** Raise a notice on the app's surface. With none mounted (a test, the first frame) the words go to the console instead of nowhere. */
export function raiseNotice(notice: AppNotice): void {
  const resolved = { ...notice, level: notice.level ?? "info" }
  if (sink) sink.show(resolved)
  else console.warn(`[notice] ${resolved.level}: ${resolved.title}`)
}

/** Take back the notice raised with this key, such as an Undo whose Todo has moved again. Nothing happens once it has gone. */
export function dismissNotice(key: string): void {
  sink?.dismiss?.(key)
}

/** Test-only: drop the registration so a suite starts from a known state. */
export function clearNoticeSink(): void {
  sink = null
  held = null
}
