import { appPath, isAppId } from './types'

/**
 * An app's full view as a tab, at `/apps/<id>` and below. An app may have several open: the first is `apps:<id>` and
 * each further one `apps:<id>:<serial>` (split-layout.ts `newAppTab`), and which of them an address means is decided
 * by app-tab-instances.ts. The prefix is `apps:`, not the built-in pages' `app:`, so an app named `settings` has a
 * tab beside the Settings page's and the two never meet. The path below the app's address is the tab's state, so a
 * tab stays one while its address still deep-links.
 */
export const CUSTOM_APP_TAB_PREFIX = 'apps:'

export interface CustomAppTabRef {
  appId: string
  /** Set on a further tab of an app, absent on its first. */
  serial?: number
}

export function customAppTabId(appId: string, serial?: number): string {
  return serial === undefined ? `${CUSTOM_APP_TAB_PREFIX}${appId}` : `${CUSTOM_APP_TAB_PREFIX}${appId}:${serial}`
}

export function parseCustomAppTabId(tabId: string): CustomAppTabRef | null {
  if (!tabId.startsWith(CUSTOM_APP_TAB_PREFIX)) return null
  const [appId = '', serial, ...rest] = tabId.slice(CUSTOM_APP_TAB_PREFIX.length).split(':')
  if (!isAppId(appId) || rest.length) return null
  if (serial === undefined) return { appId }
  return /^[1-9]\d*$/.test(serial) ? { appId, serial: Number(serial) } : null
}

const DRAG_SUFFIX = ':new'

/**
 * What a drag of an app's rail item carries: a request for a tab of the app where it is let go, which becomes one
 * there (split-layout.ts `resolveDragTab`), another one when a tab of it is already open. It is never a tab's own id.
 */
export function customAppDragId(appId: string): string {
  return `${CUSTOM_APP_TAB_PREFIX}${appId}${DRAG_SUFFIX}`
}

export function parseCustomAppDragId(dragId: string): string | null {
  if (!dragId.startsWith(CUSTOM_APP_TAB_PREFIX) || !dragId.endsWith(DRAG_SUFFIX)) return null
  const appId = dragId.slice(CUSTOM_APP_TAB_PREFIX.length, -DRAG_SUFFIX.length)
  return isAppId(appId) ? appId : null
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
