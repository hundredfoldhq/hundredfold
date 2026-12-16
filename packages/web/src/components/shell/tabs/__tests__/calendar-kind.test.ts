import { describe, expect, it } from 'vitest'
import { resolveTabId, tabForLocation, tabIcon, tabPath, tabTitle } from '../registry'
import { isDocTabId, parseDocTabId } from '@/routes/chat/layout/tab-kind'
import { closeSession, createSplitLayout, groupsOf, openDocTab, type SplitLayout } from '@/routes/chat/layout/split-layout'

const tabs = (layout: SplitLayout) => groupsOf(layout).map((group) => group.tabs)

describe('the calendar tab kind', () => {
  it('is what /calendar names, under its own title and glyph', () => {
    expect(tabForLocation({ pathname: '/calendar', search: '' })).toEqual({ tabId: 'calendar:', state: undefined })
    expect(tabForLocation({ pathname: '/calendar/week', search: '' })).toBeNull()
    expect(tabPath('calendar:', undefined)).toBe('/calendar')
    expect(tabTitle('calendar:', undefined)).toBe('Calendar')
    expect(tabIcon('calendar:')).toBe('calendar')
  })

  it('has one id, and no other under its prefix', () => {
    expect(resolveTabId('calendar:')).not.toBeNull()
    expect(resolveTabId('calendar:2')).toBeNull()
  })

  it('is a document tab', () => {
    expect(isDocTabId('calendar:')).toBe(true)
    expect(parseDocTabId('calendar:')).toEqual({ kind: 'calendar' })
  })

  it('belongs to no chat: it opens alone, and stays when the chat beside it closes', () => {
    expect(tabs(openDocTab(createSplitLayout([], null), null, 'calendar:'))).toEqual([['calendar:']])
    const beside = openDocTab(createSplitLayout(['chat-a'], 'chat-a'), null, 'calendar:')
    expect(tabs(beside)).toEqual([['chat-a', 'calendar:']])
    expect(tabs(closeSession(beside, 'chat-a'))).toEqual([['calendar:']])
  })
})
