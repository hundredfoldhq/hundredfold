/**
 * How the app tells the person something no screen of its own is showing: a
 * lazy dialog that would not load, a failure with no place on the page. The
 * surface (`components/ui/notices.tsx`, mounted once for every route)
 * registers here as it mounts, mirroring `apps/sdk/host-bridge.ts`: the
 * callers are event handlers and promise rejections, not renders, so a
 * module-level registration is how they reach it.
 *
 * Custom apps reach the same surface through `host.notify`, which keeps its
 * own seam in the SDK; the surface registers on both and tags where each came
 * from, so an app in a loop can crowd out other apps' notices but never one of
 * the dashboard's.
 */

/** How loud a notice is. Info stays on the neutral text ramp, the others take a status dot. */
export type NoticeLevel = "info" | "warning" | "error"

export interface AppNotice {
  title: string
  description?: string
  level?: NoticeLevel
  /** How long it stays, when the usual few seconds are too short to read it. */
  dismissAfterMs?: number
  /** One thing to do about it, such as taking it back. Pressing it also dismisses the notice. */
  action?: { label: string; run: () => void }
  /** Runs when the person closes it, rather than when its time runs out. */
  onDismiss?: () => void
  /** A notice takes the place of the one on screen from the same source with the same key. */
  replaceKey?: string
}

/** The surface receives the notice with its level already resolved. */
export type NoticeSink = (notice: AppNotice & { level: NoticeLevel }) => void

let sink: NoticeSink | null = null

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
  sink({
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
  held = { notice: { ...notice, replaceKey: "held" }, ms }
  showHeld()
}

/** Returns the way to unregister, which does nothing if another surface has registered since. */
export function registerNoticeSink(fn: NoticeSink): () => void {
  sink = fn
  showHeld()
  return () => {
    if (sink === fn) sink = null
  }
}

/** Raise a notice on the app's surface. With none mounted (a test, the first frame) the words go to the console instead of nowhere. */
export function raiseNotice(notice: AppNotice): void {
  const resolved = { ...notice, level: notice.level ?? "info" }
  if (sink) sink(resolved)
  else console.warn(`[notice] ${resolved.level}: ${resolved.title}`)
}

/** Test-only: drop the registration so a suite starts from a known state. */
export function clearNoticeSink(): void {
  sink = null
  held = null
}
