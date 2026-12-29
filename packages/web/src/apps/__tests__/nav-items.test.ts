import { describe, expect, it } from 'vitest'
import { BOTTOM_BAR_PLACES, navigationFor } from '@/lib/nav'
import { keepViews } from '../directory'
import { appIdOfNavId, appNavId, appNavItems } from '../nav-items'
import { appRow } from './fixtures'

const ids = (items: { id: string }[]) => items.map((item) => item.id)
const rows = [appRow('meal-prep', { name: 'Meal prep', hasPanel: true }), appRow('journal', { name: 'Journal' })]

describe('appNavItems', () => {
  it('makes an item from a row alone: id, address, label, and whether it has a panel', () => {
    const [item] = appNavItems([appRow('meal-prep', { name: 'Meal prep', hasPanel: true, hasPage: true })])
    expect(item).toMatchObject({ id: 'app:meal-prep', href: '/apps/meal-prep', label: 'Meal prep', app: { id: 'meal-prep', hasPanel: true, hasPage: true } })
    expect(typeof item!.icon).toBe('function')
  })

  it('leaves out an app that is off or has nothing to show', () => {
    const items = appNavItems([
      appRow('off', { enabled: false, status: 'disabled' }),
      appRow('headless', { hasPage: false, hasPanel: false }),
      appRow('panel-only', { hasPage: false, hasPanel: true }),
    ])
    expect(ids(items)).toEqual(['app:panel-only'])
  })

  it('keeps the item of an app that went to error, so there is a place to read why', () => {
    const before = [appRow('meal-prep', { name: 'Meal prep', hasPanel: true, icon: { svg: false, name: 'clock' } })]
    // As the gateway lists a build that failed: it cannot say what the app has, and goes by its id.
    const after = [appRow('meal-prep', { status: 'error', error: 'x', name: 'meal-prep', hasPage: false, hasPanel: false, build: undefined })]
    const kept = keepViews(before, after)
    expect(kept[0]).toMatchObject({ name: 'Meal prep', hasPage: true, hasPanel: true, status: 'error', icon: { name: 'clock' } })
    expect(ids(appNavItems(kept))).toEqual(['app:meal-prep'])
    // Nothing to keep for one that never loaded, and nothing is carried onto a working app that dropped its views.
    expect(appNavItems(keepViews([], after))).toEqual([])
    expect(keepViews(before, [appRow('meal-prep', { hasPage: false, hasPanel: false })])[0]!.hasPanel).toBe(false)
  })

  it('gives the same icon component for the same app, so a row is not remounted when the list is read again', () => {
    const first = appNavItems([appRow('a', { icon: { svg: true } })])[0]!.icon
    const again = appNavItems([appRow('a', { icon: { svg: true }, name: 'Renamed' })])[0]!.icon
    expect(again).toBe(first)
  })

  it('names the app behind a navigation id', () => {
    expect(appNavId('meal-prep')).toBe('app:meal-prep')
    expect(appIdOfNavId('app:meal-prep')).toBe('meal-prep')
    expect(appIdOfNavId('todos')).toBeNull()
    expect(appIdOfNavId('app:')).toBeNull()
  })
})

describe('navigationFor with apps', () => {
  const apps = appNavItems(rows)

  it('puts apps after the built-in pages by default and before Settings in More', () => {
    const nav = navigationFor(false, false, {}, apps)
    const rail = ids(nav.sidebarItems)
    expect(rail.indexOf('app:meal-prep')).toBeGreaterThan(rail.indexOf('skills'))
    expect(rail.slice(0, 2)).toEqual(['chat', 'consoles'])
    const more = ids(nav.moreItems)
    expect(more.at(-1)).toBe('settings')
    expect(more.indexOf('app:journal')).toBeLessThan(more.indexOf('settings'))
  })

  it('is unchanged with no apps', () => {
    expect(ids(navigationFor(false, false, {}, []).sidebarItems)).toEqual(ids(navigationFor(false).sidebarItems))
  })

  it('places an app where the sidebar list names it', () => {
    const nav = navigationFor(false, false, { sidebar: ['chat', 'app:meal-prep', 'todos'] }, apps)
    expect(ids(nav.sidebarItems).slice(0, 3)).toEqual(['chat', 'app:meal-prep', 'todos'])
  })

  it('pins an app to the phone bar and spills the fifth to More', () => {
    const bar = ['chat', 'app:meal-prep', 'todos', 'org', 'app:journal']
    const nav = navigationFor(false, false, { bottomBar: bar }, apps)
    expect(ids(nav.mobileItems)).toEqual(['chat', 'app:meal-prep', 'todos', 'org', 'more'])
    expect(nav.pinnedItems).toHaveLength(5)
    expect(BOTTOM_BAR_PLACES).toBe(4)
    // The one past the fourth place is on More.
    expect(ids(nav.moreItems)).toContain('app:journal')
    expect(ids(nav.moreItems)).not.toContain('app:meal-prep')
  })

  it('orders More by its list', () => {
    const nav = navigationFor(false, false, { more: ['app:journal', 'settings'] }, apps)
    expect(ids(nav.moreItems).slice(0, 2)).toEqual(['app:journal', 'settings'])
  })

  it('skips a listed app that is not there and keeps its place for when it is', () => {
    const missing = navigationFor(false, false, { sidebar: ['app:gone', 'chat'] }, apps)
    expect(ids(missing.sidebarItems)).not.toContain('app:gone')
    expect(ids(missing.sidebarItems)[0]).toBe('chat')
  })

  it('carries each app item with its icon in every list that holds it', () => {
    const nav = navigationFor(false, false, { bottomBar: ['app:meal-prep'] }, apps)
    const icon = apps[0]!.icon
    expect(nav.sidebarItems.find((item) => item.id === 'app:meal-prep')!.icon).toBe(icon)
    expect(nav.mobileItems.find((item) => item.id === 'app:meal-prep')!.icon).toBe(icon)
    expect(navigationFor(false, false, {}, apps).moreItems.find((item) => item.id === 'app:meal-prep')!.icon).toBe(icon)
  })
})
