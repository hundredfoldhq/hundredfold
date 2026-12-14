import { describe, expect, it } from 'vitest'
import { AREAS, type ResolvedContribution } from '@/contrib/types'
import { goneContributionTabs } from '../route-location'

const route = (id: string, path: string): ResolvedContribution =>
  ({ id, area: AREAS.routes, data: { path }, source: `plugin:${id.split(':')[0]}` }) as unknown as ResolvedContribution

const installed = (id: string, status: 'loaded' | 'disabled' | 'error' = 'loaded') => ({ id, status })

describe('the plugin pages whose plugin is gone', () => {
  it('names the page tabs of a plugin the gateway no longer lists, and nothing else', () => {
    const tabs = ['a', 'app:settings', 'app:contrib:demo:inbox', 'app:contrib:gone:page', 'todos:']
    expect(goneContributionTabs(tabs, [route('demo:inbox', '/inbox/:id')], [installed('demo')])).toEqual(['app:contrib:gone:page'])
  })

  it('names none while every plugin page is contributed', () => {
    expect(goneContributionTabs(['app:contrib:demo:inbox'], [route('demo:inbox', '/inbox')], [installed('demo')])).toEqual([])
  })

  it('names none while the plugin list could not be read: an unreachable gateway is no evidence a plugin is gone', () => {
    expect(goneContributionTabs(['app:contrib:demo:inbox'], [], undefined)).toEqual([])
  })

  it('keeps the page of a plugin still installed whose page is hidden for now, or that will not compile', () => {
    expect(goneContributionTabs(['app:contrib:demo:inbox'], [], [installed('demo')])).toEqual([])
    expect(goneContributionTabs(['app:contrib:demo:inbox'], [], [installed('demo', 'error')])).toEqual([])
  })

  it('names the page of a plugin the operator disabled', () => {
    expect(goneContributionTabs(['app:contrib:demo:inbox'], [], [installed('demo', 'disabled')])).toEqual(['app:contrib:demo:inbox'])
  })
})
