import type { NavItem } from '@/lib/nav'
import { appIconComponent } from './app-icon'
import { appPath, type AppRow } from './types'

/** The id an app's item has in the navigation lists of `config.yaml`: `app:<id>`. */
export const APP_NAV_PREFIX = 'app:'

export function appNavId(appId: string): string {
  return `${APP_NAV_PREFIX}${appId}`
}

/** The app id behind a navigation id, or null for a built-in item. */
export function appIdOfNavId(navId: string): string | null {
  return navId.startsWith(APP_NAV_PREFIX) && navId.length > APP_NAV_PREFIX.length ? navId.slice(APP_NAV_PREFIX.length) : null
}

/**
 * An app's place in the rail, the bottom bar and More, from its row alone: no app code is loaded to draw it (FR-037).
 * Only an app that is on and has something to show gets one: a page, a panel, or both. One that went to error keeps it,
 * so there is a place to read why. The icon is the app's own,
 * cleaned, or the named one, drawn by `appIconComponent`.
 */
export function appNavItems(rows: readonly AppRow[] | undefined): NavItem[] {
  return (rows ?? [])
    .filter((row) => row.enabled && (row.hasPage || row.hasPanel))
    .map((row) => ({
      id: appNavId(row.id),
      href: appPath(row.id),
      label: row.name || row.id,
      icon: appIconComponent(row),
      app: { id: row.id, hasPanel: row.hasPanel, hasPage: row.hasPage },
    }))
}
