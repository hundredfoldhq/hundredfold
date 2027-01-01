// Why an app in a note is not drawn, and why one that ran was stopped, in the words of its box.
import { AppsApiError } from "@/apps/api"
import type { StopReason } from "@/apps/frame/mount"
import type { AppRow } from "@/apps/types"

export interface Why {
  says: string
  more?: string
  /** What a press can do about it. */
  offer?: "start" | "settings"
}

interface Asked {
  plain: boolean
  row: AppRow | undefined
  /** The apps have been read, so one that is not there is not installed. */
  known: boolean
  error: unknown
}

/** A member's session, and a gateway without them, has no custom apps. Any other failure to read them may pass. */
export const hasNoApps = (error: unknown): boolean => error instanceof AppsApiError && [401, 403, 404].includes(error.status)

/** Null for an app that can be drawn. Nothing is said while it is not known yet. Whoever is told of an app at all may turn it on. */
export function whyNot({ plain, row, known, error }: Asked): Why | null {
  if (!plain) return { says: "This app can’t be shown." }
  if (hasNoApps(error)) return { says: "You can’t use custom apps here." }
  if (!row) return { says: known ? "This app is not installed." : "" }
  if (!row.enabled) return { says: "This app is off.", offer: "settings" }
  return row.status === "error" ? { says: "This app could not load.", more: row.error } : null
}

const STOPPED: Record<StopReason, Why> = {
  late: { says: "This app could not load.", offer: "start" },
  left: { says: "This app was stopped.", more: "It left its own page for another.", offer: "start" },
  keyboard: { says: "This app was stopped.", more: "It kept taking the keyboard.", offer: "start" },
  exposed: { says: "This app can’t run here.", more: "Open it in a browser instead." },
  address: { says: "This app can’t run at this address.", more: "Open the dashboard at a name of letters, digits, dots and hyphens, or at an address such as 192.168.0.10." },
}

export const whyStopped = (reason: StopReason, more?: string): Why => ({ ...STOPPED[reason], ...(more ? { more } : {}) })
