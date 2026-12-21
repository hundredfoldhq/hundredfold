import { describe, expect, it } from 'vitest'
import { clearAppDirectory, setAppDirectory } from '@/apps/directory'
import { appRow } from '@/apps/__tests__/fixtures'
import { isAppTabId, isUnknownTabId, tabForLocation, tabIcon, tabKindOf, tabPath, tabTitle } from '../registry'
import { appTabId } from '../app-tabs'

describe('the apps:<id> tab kind', () => {
  it('is its own kind, beside the built-in page tabs', () => {
    expect(tabKindOf('apps:meal-prep')).toBe('apps')
    expect(tabKindOf('app:settings')).toBe('app')
    expect(isAppTabId('apps:meal-prep')).toBe(true)
    expect(isUnknownTabId('apps:meal-prep')).toBe(false)
  })

  it('keeps an app named settings apart from the Settings page', () => {
    expect(appTabId({ page: 'settings' })).toBe('app:settings')
    expect(tabForLocation({ pathname: '/apps/settings', search: '' })).toEqual({ tabId: 'apps:settings', state: undefined })
    expect(tabForLocation({ pathname: '/settings', search: '' })).toMatchObject({ tabId: 'app:settings' })
    expect(tabPath('apps:settings', undefined)).toBe('/apps/settings')
    expect(tabPath('app:settings', {})).toBe('/settings')
  })

  it('reads the path below the app as the tab state and writes it back', () => {
    const match = tabForLocation({ pathname: '/apps/meal-prep/session/today', search: '?x=1' })
    expect(match).toEqual({ tabId: 'apps:meal-prep', state: { path: '/session/today', search: '?x=1' } })
    expect(tabPath('apps:meal-prep', match!.state)).toBe('/apps/meal-prep/session/today?x=1')
    expect(tabPath('apps:meal-prep', undefined)).toBe('/apps/meal-prep')
  })

  it('refuses an id that is not an app id', () => {
    expect(isUnknownTabId('apps:')).toBe(true)
    expect(isUnknownTabId('apps:Not An Id')).toBe(true)
    expect(tabForLocation({ pathname: '/apps/Not%20An%20Id', search: '' })).toBeNull()
    expect(tabForLocation({ pathname: '/apps', search: '' })).toBeNull()
  })

  it('is titled with the app\'s name once the list is read, and its id before', () => {
    clearAppDirectory()
    expect(tabTitle('apps:meal-prep', undefined)).toBe('meal-prep')
    setAppDirectory([appRow('meal-prep', { name: 'Meal prep' })])
    expect(tabTitle('apps:meal-prep', undefined)).toBe('Meal prep')
    expect(tabIcon('apps:meal-prep')).toBe('custom-app')
    clearAppDirectory()
  })
})
