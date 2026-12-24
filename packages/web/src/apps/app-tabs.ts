import { appPath, isAppId } from './types'

/**
 * An app's full view as a tab: `apps:<id>`, one per app, at `/apps/<id>` and below. The prefix is `apps:`, not the
 * built-in pages' `app:`, so an app named `settings` has a tab beside the Settings page's and the two never meet.
 * The path below the app's address is the tab's state, so the tab stays one while its address still deep-links.
 */
export const CUSTOM_APP_TAB_PREFIX = 'apps:'

export interface CustomAppTabRef {
  appId: string
}

export function customAppTabId(appId: string): string {
  return `${CUSTOM_APP_TAB_PREFIX}${appId}`
}

export function parseCustomAppTabId(tabId: string): CustomAppTabRef | null {
  if (!tabId.startsWith(CUSTOM_APP_TAB_PREFIX)) return null
  const appId = tabId.slice(CUSTOM_APP_TAB_PREFIX.length)
  return isAppId(appId) ? { appId } : null
}

export function isCustomAppTabId(tabId: string): boolean {
  return parseCustomAppTabId(tabId) !== null
}

export interface CustomAppTabState {
  /** The path below `/apps/<id>`; absent at the top. */
  path?: string
  search?: string
}

/** The app and path an address names, or null when it is not an app's address. `/apps/meal-prep/session/today` is
 *  `meal-prep` at `/session/today`. */
export function matchCustomAppPath(pathname: string): { ref: CustomAppTabRef; state?: CustomAppTabState } | null {
  const match = /^\/apps\/([^/]+)(\/.*)?$/.exec(pathname)
  if (!match) return null
  let appId: string
  try {
    appId = decodeURIComponent(match[1]!)
  } catch {
    return null
  }
  if (!isAppId(appId)) return null
  const below = match[2] && match[2] !== '/' ? match[2] : undefined
  return { ref: { appId }, state: below ? { path: below } : undefined }
}

export function customAppTabPath(ref: CustomAppTabRef, state: CustomAppTabState | undefined): string {
  const path = typeof state?.path === 'string' && state.path.startsWith('/') ? state.path : '/'
  const search = typeof state?.search === 'string' && state.search.startsWith('?') ? state.search : ''
  return `${appPath(ref.appId, path)}${search}`
}
