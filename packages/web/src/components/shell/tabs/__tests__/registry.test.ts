import { describe, expect, it } from 'vitest'
import { APP_ROUTES } from '@/lib/app-routes'
import { SETTINGS_SECTIONS, setContributionPages } from '../app-tabs'
import { isAppTabId, isUnknownTabId, tabForLocation, tabIcon, tabKindOf, tabPath, tabTitle, type TabContext } from '../registry'

const at = (path: string) => {
  const [pathname, search = ''] = path.split('?')
  return tabForLocation({ pathname, search: search ? `?${search}` : '' })
}

const SESSION = '8f14e45f-ceea-467a-9575-2a5d7c1d1a01'

describe('the unknown-kind rule', () => {
  it('reads an id with no prefix as a session, and one with a prefix by the kind that owns it', () => {
    expect(tabKindOf(SESSION)).toBe('session')
    expect(tabKindOf('todo:ENG-1')).toBe('todo')
    expect(tabKindOf('todo-board:ENG-1')).toBe('todo-board')
    expect(tabKindOf('todos:')).toBe('todos')
    expect(tabKindOf('new:n=3')).toBe('new-chat')
    expect(tabKindOf('app:settings')).toBe('app')
    expect(tabKindOf('app:contrib:inbox.route')).toBe('app')
    expect(tabKindOf('image:url=%2Fapi%2Ffiles%2Fx&name=x.png')).toBe('view')
  })

  it('calls an id unknown when no kind owns its prefix, or its owner cannot read it', () => {
    for (const id of ['calendar:x', 'app:nope', 'app:contrib:', 'todo-board:not-a-todo', 'view:url=https%3A%2F%2Fexample.com%2Fa.png', 'file:', '']) {
      expect(isUnknownTabId(id), id).toBe(true)
      expect(tabKindOf(id), id).toBeNull()
    }
    expect(isUnknownTabId(SESSION)).toBe(false)
  })

  it('draws a session as a console when its session is a terminal, and as a chat until it loads', () => {
    const terminal: TabContext = { session: () => ({ id: SESSION, engine: 'terminal', title: 'build' }) }
    expect(tabIcon(SESSION, terminal)).toBe('console')
    expect(tabTitle(SESSION, undefined, terminal)).toBe('build')
    expect(tabIcon(SESSION)).toBe('chat')
  })

  it('names an untitled console a console, not a chat', () => {
    const terminal: TabContext = { session: () => ({ id: SESSION, engine: 'terminal', source: 'terminal', title: null }) }
    expect(tabTitle(SESSION, undefined, terminal)).toBe('Console')
    expect(tabTitle(SESSION, undefined)).toBe('Chat')
  })
})

describe('paths and tabs', () => {
  it.each([
    ['/settings', 'app:settings', undefined],
    ['/settings/engines', 'app:settings', { section: 'engines' }],
    ['/settings/plugins', 'app:settings', { section: 'plugins' }],
    ['/settings/usage', 'app:settings', { section: 'usage' }],
    ['/org', 'app:org', undefined],
    ['/cron', 'app:cron', undefined],
    ['/cron/nightly', 'app:cron', { jobId: 'nightly' }],
    ['/limits', 'app:limits', undefined],
    ['/notes', 'app:notes', undefined],
    ['/notes/n/ideas.md', 'app:notes', { path: 'n/ideas.md' }],
    ['/auto-dispatch', 'app:auto-dispatch', undefined],
    ['/hooks', 'app:hooks', undefined],
    ['/logs', 'app:logs', undefined],
    ['/skills', 'app:skills', undefined],
    ['/skills/review', 'app:skills', { name: 'review' }],
    ['/todos', 'todos:', undefined],
    ['/todos/b/plt', 'todos:', { board: 'plt' }],
    ['/todos/ENG-214', 'todo:ENG-214', undefined],
    [`/?session=${SESSION}`, SESSION, undefined],
  ])('%s opens %s, and the tab\'s path is that path again', (path, tabId, state) => {
    const tab = at(path)
    expect(tab?.tabId).toBe(tabId)
    expect(tab?.state && Object.keys(tab.state as object).length ? tab.state : undefined).toEqual(state)
    expect(tabPath(tabId, tab?.state)).toBe(path)
  })

  it('keeps Token analytics\' filters as the Settings tab\'s, so switching tabs away and back returns them', () => {
    const search = '?range=7d&bucket=week&engine=claude&engine=codex&hide=cacheRead'
    const tab = at(`/settings/usage${search}`)
    expect(tab).toEqual({ tabId: 'app:settings', state: { section: 'usage', search } })
    expect(tabPath('app:settings', tab?.state)).toBe(`/settings/usage${search}`)
    // The section list's own links carry no query, so another section does not inherit the filters.
    expect(at('/settings/engines')?.state).toEqual({ section: 'engines' })
  })

  it('keeps an app page\'s query as tab state, so a filtered list comes back as it was', () => {
    const tab = at('/cron?status=failed&q=nightly')
    expect(tab).toEqual({ tabId: 'app:cron', state: { search: '?status=failed&q=nightly' } })
    expect(tabPath('app:cron', tab?.state)).toBe('/cron?status=failed&q=nightly')
    expect(tabPath('app:cron', { jobId: 'nightly', search: '?tab=runs' })).toBe('/cron/nightly?tab=runs')
  })

  it('opens a gateway file at /view as a view tab', () => {
    const tab = at('/view?src=%2Fapi%2Ffiles%2Fshot-1&name=chart.png')
    expect(tab?.tabId).toBe('view:url=%2Fapi%2Ffiles%2Fshot-1&name=chart.png')
    expect(tabPath(tab!.tabId, undefined)).toBe('/view?src=%2Fapi%2Ffiles%2Fshot-1&name=chart.png')
  })

  it('opens no tab for the bare route, an unknown section, or a page no tab owns', () => {
    for (const path of ['/', '/settings/nope', '/more', '/file?path=%2Fx', '/todos/not-a-todo', '/?session=calendar:x']) expect(at(path), path).toBeNull()
  })

  it('leaves the URL alone for a tab with no address of its own', () => {
    for (const id of ['new:n=1', 'todo-board:ENG-1', 'file:path=%2Fx', 'subagent:session=s&agent=a']) expect(tabPath(id, undefined), id).toBeNull()
  })

  it('names every rail destination in the route table as an app tab', () => {
    const pages = APP_ROUTES.map((route) => route.surface).filter((surface) => ['settings', 'org', 'cron', 'limits', 'notes', 'auto-dispatch', 'hooks', 'logs', 'skills'].includes(surface))
    for (const surface of new Set(pages)) expect(isAppTabId(`app:${surface}`), surface).toBe(true)
  })

  it('keeps every Settings section addressable', () => {
    for (const section of SETTINGS_SECTIONS) expect(tabPath('app:settings', { section })).toBe(`/settings/${section}`)
  })

  it('gives a plugin page its contribution\'s path and title once the shell knows them', () => {
    expect(tabPath('app:contrib:inbox.route', undefined)).toBeNull()
    setContributionPages({ title: () => 'Inbox', toPath: (_id, state) => `/inbox/${String((state?.params as { id?: string } | undefined)?.id ?? '')}` })
    try {
      expect(tabTitle('app:contrib:inbox.route', undefined)).toBe('Inbox')
      expect(tabPath('app:contrib:inbox.route', { params: { id: 'm1' } })).toBe('/inbox/m1')
    } finally {
      setContributionPages(null)
    }
  })
})
