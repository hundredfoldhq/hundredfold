import type { TabIconName } from './registry'

/**
 * The app kinds: every rail destination that is a page rather than a chat or a console (plan D5, D9). Each is a
 * singleton tab, `app:<page>`, whose inner location (a Settings section, a cron job, a skill, a note path) is tab
 * state, so the tab stays one while its URL still deep-links. A plugin's page is `app:contrib:<contributionId>`,
 * its `:param` values tab state; its paths are the contribution's, which only the shell knows.
 */

export type AppPageId = 'settings' | 'org' | 'cron' | 'limits' | 'statistics' | 'notes' | 'auto-dispatch' | 'hooks' | 'logs' | 'skills'

export type AppTabRef = { page: AppPageId } | { page: 'contrib'; contributionId: string }

export type AppTabState = Record<string, unknown>

export interface AppPage {
  id: AppPageId
  title: string
  icon: TabIconName
  matchPath(pathname: string): { state: AppTabState } | null
  /** Null for a page with no address (a plugin page whose contribution has gone). */
  toPath(state: AppTabState | undefined): string | null
}

/** The Settings sections, in the order the section list shows them (data-model "Settings sections"). */
export const SETTINGS_SECTIONS = [
  'appearance', 'navigation', 'branding', 'pairing', 'people', 'shortcuts', 'calendar', 'gateway', 'engines', 'sessions', 'connectors', 'cron', 'logging', 'voice', 'apps', 'plugins', 'reset',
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
    toPath: (state) => {
      const value = stringOf(state, key)
      return value ? `${base}/${encodeURIComponent(value)}` : base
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
  plainPage('statistics', 'Statistics', 'statistics', '/statistics'),
  notesPage,
  plainPage('auto-dispatch', 'Auto-Dispatch', 'auto-dispatch', '/auto-dispatch'),
  plainPage('hooks', 'Hooks', 'hooks', '/hooks'),
  plainPage('logs', 'Activity', 'logs', '/logs'),
  pageWithChild({ id: 'skills', title: 'Skills', icon: 'skills', base: '/skills', key: 'name' }),
]

const APP_PREFIX = 'app:'
const CONTRIB_PREFIX = 'contrib:'

export function appTabId(ref: AppTabRef): string {
  return ref.page === 'contrib' ? `${APP_PREFIX}${CONTRIB_PREFIX}${ref.contributionId}` : `${APP_PREFIX}${ref.page}`
}

export function parseAppTabId(tabId: string): AppTabRef | null {
  if (!tabId.startsWith(APP_PREFIX)) return null
  const rest = tabId.slice(APP_PREFIX.length)
  if (rest.startsWith(CONTRIB_PREFIX)) {
    const contributionId = rest.slice(CONTRIB_PREFIX.length)
    return contributionId ? { page: 'contrib', contributionId } : null
  }
  const page = APP_PAGES.find((candidate) => candidate.id === rest)
  return page ? { page: page.id } : null
}

/** What a plugin page's tab needs from the shell, which holds the contributions. */
export interface ContributionPages {
  title(contributionId: string): string | null
  toPath(contributionId: string, state: AppTabState | undefined): string | null
}

let contributionPages: ContributionPages | null = null

/** Set by the shell once it knows the plugin contributions. */
export function setContributionPages(pages: ContributionPages | null): void {
  contributionPages = pages
}

/** The page behind an app tab ref, contributed pages included. */
export function appPage(ref: AppTabRef): Pick<AppPage, 'title' | 'icon' | 'toPath'> | null {
  if (ref.page !== 'contrib') return APP_PAGES.find((page) => page.id === ref.page) ?? null
  const { contributionId } = ref
  return {
    title: contributionPages?.title(contributionId) ?? 'Plugin',
    icon: 'plugin',
    toPath: (state) => contributionPages?.toPath(contributionId, state) ?? null,
  }
}
