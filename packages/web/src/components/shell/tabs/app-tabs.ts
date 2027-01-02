import type { TabIconName } from './registry'

/**
 * The app kinds: every rail destination that is a page rather than a chat or a console (plan D5, D9). Each is a
 * singleton tab, `app:<page>`, whose inner location (a Settings section, a cron job, a skill, a note path) is tab
 * state, so the tab stays one while its URL still deep-links.
 */

export type AppPageId = 'settings' | 'org' | 'cron' | 'limits' | 'memory' | 'statistics' | 'notes' | 'auto-dispatch' | 'work' | 'hooks' | 'logs' | 'skills'

export type AppTabRef = { page: AppPageId }

export type AppTabState = Record<string, unknown>

export interface AppPage {
  id: AppPageId
  title: string
  icon: TabIconName
  matchPath(pathname: string): { state: AppTabState } | null
  toPath(state: AppTabState | undefined): string
}

/** The Settings sections, in the order the section list shows them (data-model "Settings sections"). */
export const SETTINGS_SECTIONS = [
  'appearance', 'navigation', 'branding', 'pairing', 'people', 'shortcuts', 'calendar', 'work', 'gateway', 'engines', 'sessions', 'connectors', 'cron', 'logging', 'voice', 'apps', 'reset',
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return typeof value === 'string' && (SETTINGS_SECTIONS as readonly string[]).includes(value)
}

function stringOf(state: AppTabState | undefined, key: string): string | null {
  const value = state?.[key]
  return typeof value === 'string' && value ? value : null
}

/** A page at `base`, with an optional single segment below it held as `key` in its tab state. */
function pageWithChild({ id, title, icon, base, key, accept = () => true }: { id: AppPageId; title: string; icon: TabIconName; base: string; key: string; accept?: (value: string) => boolean }): AppPage {
  return {
    id, title, icon,
    matchPath: (pathname) => {
      if (pathname === base) return { state: {} }
      if (!pathname.startsWith(`${base}/`)) return null
      const rest = pathname.slice(base.length + 1)
      if (!rest || rest.includes('/')) return null
      const value = decodeURIComponent(rest)
      return accept(value) ? { state: { [key]: value } } : null
    },
    // A stored value this build no longer accepts (a Settings section since removed) reads as the page itself.
    toPath: (state) => {
      const value = stringOf(state, key)
      return value && accept(value) ? `${base}/${encodeURIComponent(value)}` : base
    },
  }
}

function plainPage(id: AppPageId, title: string, icon: TabIconName, path: string): AppPage {
  return { id, title, icon, matchPath: (pathname) => (pathname === path ? { state: {} } : null), toPath: () => path }
}

const notesPage: AppPage = {
  id: 'notes',
  title: 'Notes',
  icon: 'notes',
  // A note or folder deep link keeps the rest of the path (/notes/f/<folder>, /notes/n/<rel>).
  matchPath: (pathname) => {
    if (pathname === '/notes') return { state: {} }
    return pathname.startsWith('/notes/') && pathname.length > '/notes/'.length ? { state: { path: pathname.slice('/notes/'.length) } } : null
  },
  toPath: (state) => {
    const path = stringOf(state, 'path')
    return path ? `/notes/${path}` : '/notes'
  },
}

export const APP_PAGES: readonly AppPage[] = [
  pageWithChild({ id: 'settings', title: 'Settings', icon: 'settings', base: '/settings', key: 'section', accept: isSettingsSection }),
  plainPage('org', 'Org', 'org', '/org'),
  pageWithChild({ id: 'cron', title: 'Cron', icon: 'cron', base: '/cron', key: 'jobId' }),
  plainPage('limits', 'Engines', 'limits', '/limits'),
  plainPage('memory', 'Memory', 'memory', '/memory'),
  plainPage('statistics', 'Statistics', 'statistics', '/statistics'),
  notesPage,
  plainPage('auto-dispatch', 'Auto-Dispatch', 'auto-dispatch', '/auto-dispatch'),
  plainPage('work', 'Work', 'work', '/work'),
  plainPage('hooks', 'Hooks', 'hooks', '/hooks'),
  plainPage('logs', 'Activity', 'logs', '/logs'),
  pageWithChild({ id: 'skills', title: 'Skills', icon: 'skills', base: '/skills', key: 'name' }),
]

const APP_PREFIX = 'app:'

export function appTabId(ref: AppTabRef): string {
  return `${APP_PREFIX}${ref.page}`
}

export function parseAppTabId(tabId: string): AppTabRef | null {
  if (!tabId.startsWith(APP_PREFIX)) return null
  const page = APP_PAGES.find((candidate) => candidate.id === tabId.slice(APP_PREFIX.length))
  return page ? { page: page.id } : null
}

/** The page behind an app tab ref. */
export function appPage(ref: AppTabRef): AppPage {
  return APP_PAGES.find((page) => page.id === ref.page)!
}

/** The query parameters under which a page shows a view pushed over itself. */
const PUSHED_VIEWS: Partial<Record<AppPageId, readonly string[]>> = { memory: ['add', 'entry'], settings: ['webhooks'] }

/** Whether a page's tab is showing a pushed view, which on a phone takes the bottom bar's place, as a Todo's page does. */
export function appViewPushed(tabId: string, state: unknown): boolean {
  const ref = parseAppTabId(tabId)
  const search = (state as { search?: unknown } | undefined)?.search
  return !!ref && typeof search === 'string' && pushedViewParams(ref, search).length > 0
}

/** The parameters of `search` under which the page shows a view pushed over itself, with their values. */
export function pushedViewParams(ref: AppTabRef, search: string): [string, string][] {
  const params = new URLSearchParams(search)
  return (PUSHED_VIEWS[ref.page] ?? []).flatMap((name): [string, string][] => (params.has(name) ? [[name, params.get(name)!]] : []))
}
