import { describe, expect, it } from 'vitest'
import { AREAS, type ResolvedContribution } from '@/contrib/types'
import { goneContributionTabs } from '../route-location'

const route = (id: string, path: string): ResolvedContribution =>
  ({ id, area: AREAS.routes, data: { path }, source: 'plugin:demo' }) as unknown as ResolvedContribution

describe('the plugin pages whose plugin is gone', () => {
  it('names the plugin page tabs no loaded plugin contributes, and nothing else', () => {
    const tabs = ['a', 'app:settings', 'app:contrib:demo.inbox', 'app:contrib:gone.page', 'todos:']
    expect(goneContributionTabs(tabs, [route('demo.inbox', '/inbox/:id')])).toEqual(['app:contrib:gone.page'])
  })

  it('names none while every plugin page is contributed', () => {
    expect(goneContributionTabs(['app:contrib:demo.inbox'], [route('demo.inbox', '/inbox')])).toEqual([])
  })
})
