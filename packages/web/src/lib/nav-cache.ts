/**
 * What the navigation was last drawn from: the gateway's apps, their icons, the operator's order and the feature
 * switches. Kept in `localStorage` so the phone's bottom bar is whole on the first frame of a cold start, instead of
 * filling in as each read answers. It only stands in until the gateway has answered, which always wins.
 */
import type { IconImage } from "@/apps/icon-image"
import type { AppRow } from "@/apps/types"
import { navigationOrderOf, type NavigationOrder } from "./nav-order"

/** Per gateway in the native app: listed in `PROFILE_BOUND_KEYS`. */
export const NAV_CACHE_KEY = "hundredfold-nav-cache"

export interface NavFeatures {
  notesEnabled: boolean
  calendarEnabled: boolean
  memoryEnabled: boolean
  /** Absent from a gateway that has no work grants, which reads as off. */
  workGrantsEnabled?: boolean
}

export interface NavCache {
  apps?: AppRow[]
  order?: NavigationOrder
  features?: NavFeatures
  icons?: Record<string, IconImage>
}

let parsed: { raw: string; cache: NavCache } | undefined

/** Only what the navigation draws an app from: the rest of a row is live state nothing should read back. */
function navRow(row: AppRow): AppRow {
  const { id, name, enabled, hasPage, hasPanel, icon } = row
  return { id, name, enabled, hasPage, hasPanel, icon, status: "ok", warnings: [], commands: [], functions: [], webhooks: [], background: null, hasSettings: false }
}

function isRow(value: unknown): value is AppRow {
  const row = value as Partial<AppRow> | null
  return !!row && typeof row.id === "string" && typeof row.icon === "object" && row.icon !== null
}

/** A picture is only ever an SVG data URL, whatever the storage holds. */
function isIcon(value: unknown): value is IconImage {
  const icon = value as Partial<IconImage> | null
  return !!icon && typeof icon.url === "string" && icon.url.startsWith("data:image/svg+xml,") && typeof icon.themed === "boolean"
}

function parse(raw: string): NavCache {
  const stored = (JSON.parse(raw) ?? {}) as Partial<Record<keyof NavCache, unknown>>
  const features = stored.features as Partial<NavFeatures> | undefined
  return {
    apps: Array.isArray(stored.apps) ? stored.apps.filter(isRow) : undefined,
    order: stored.order ? navigationOrderOf(stored.order) : undefined,
    // A switch an older version did not keep reads as off.
    features: features
      ? {
          notesEnabled: features.notesEnabled === true,
          calendarEnabled: features.calendarEnabled === true,
          memoryEnabled: features.memoryEnabled === true,
          workGrantsEnabled: features.workGrantsEnabled === true,
        }
      : undefined,
    icons: Object.fromEntries(Object.entries((stored.icons ?? {}) as object).filter(([, icon]) => isIcon(icon))),
  }
}

/** The same object until the stored text changes. */
export function navCache(): NavCache {
  try {
    const raw = localStorage.getItem(NAV_CACHE_KEY)
    if (raw === null) return {}
    if (parsed?.raw !== raw) parsed = { raw, cache: parse(raw) }
    return parsed.cache
  } catch {
    return {}
  }
}

function write(cache: NavCache): void {
  try {
    const raw = JSON.stringify(cache)
    if (localStorage.getItem(NAV_CACHE_KEY) !== raw) localStorage.setItem(NAV_CACHE_KEY, raw)
  } catch {
    // Storage full or blocked: the next cold start fills in as the reads answer.
  }
}

/** The list just read. An icon whose app is gone, off, or has no file of its own any more goes with it. */
export function rememberApps(rows: readonly AppRow[]): void {
  const cache = navCache()
  const drawn = new Set(rows.filter((row) => row.enabled && row.icon.svg).map((row) => row.id))
  const icons = Object.fromEntries(Object.entries(cache.icons ?? {}).filter(([id]) => drawn.has(id)))
  write({ ...cache, apps: rows.map(navRow), icons })
}

export function rememberNavigationOrder(order: NavigationOrder): void {
  write({ ...navCache(), order })
}

export function rememberNavFeatures(features: NavFeatures): void {
  const { notesEnabled, calendarEnabled, memoryEnabled, workGrantsEnabled } = features
  write({ ...navCache(), features: { notesEnabled, calendarEnabled, memoryEnabled, workGrantsEnabled } })
}

export function cachedAppIcon(id: string): IconImage | undefined {
  return navCache().icons?.[id]
}

/** `null` forgets the picture. */
export function rememberAppIcon(id: string, image: IconImage | null): void {
  const cache = navCache()
  const icons = { ...cache.icons }
  if (image) icons[id] = image
  else delete icons[id]
  write({ ...cache, icons })
}

/** For a browser that is signed out, or that someone else has signed in to. */
export function clearNavCache(): void {
  try {
    localStorage.removeItem(NAV_CACHE_KEY)
  } catch {
    // Nothing kept, then.
  }
}
