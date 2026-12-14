import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { createSplitLayout, groupOfSession, groupsOf, type SplitLayout } from '../split-layout'
import { subagentTabId, type SubagentTabRef } from '../subagent-tab'
import { useSubagentTabOpener } from '../use-subagent-tab-opener'

const ref = (sessionId: string, agentId = 'a0123456789abcdef'): SubagentTabRef => ({ sessionId, agentId, description: 'Count the lines', agentType: 'general-purpose' })
const tabsOf = (layout: SplitLayout) => groupsOf(layout).flatMap((group) => group.tabs)

/* A sub-agent's conversation has nowhere to open but a tab, so the page's opener always takes it. */
describe('the page\'s opener for a sub-agent tab', () => {
  function opener(hydrated: boolean, initial: SplitLayout = createSplitLayout(['a', 'b'], 'b')) {
    return renderHook(({ ready }) => {
      const [layout, setLayout] = useState(initial)
      const open = useSubagentTabOpener(ready, (current) => current, setLayout)
      return { layout, open }
    }, { initialProps: { ready: hydrated } })
  }

  it('opens the tab beside the chat that launched it, and says so', () => {
    const { result } = opener(true)
    let opened = false
    act(() => { opened = result.current.open('a', ref('a')) })
    expect(opened).toBe(true)
    const tab = subagentTabId(ref('a'))
    expect(groupOfSession(result.current.layout, tab)?.tabs).toContain('a')
  })

  it('opens in a pane of its own where nothing is on screen to sit beside', () => {
    const { result } = opener(true, createSplitLayout([], null))
    act(() => { result.current.open('a', ref('a')) })
    expect(tabsOf(result.current.layout)).toEqual([subagentTabId(ref('a'))])
  })

  it('holds an open asked for before the stored layout loads, and opens it as a tab once it has', () => {
    const { result, rerender } = opener(false)
    let opened = false
    act(() => { opened = result.current.open('a', ref('a')) })
    expect(opened).toBe(true)
    // Not into the layout hydration is about to replace.
    expect(tabsOf(result.current.layout)).not.toContain(subagentTabId(ref('a')))

    rerender({ ready: true })

    expect(groupOfSession(result.current.layout, subagentTabId(ref('a')))?.tabs).toContain('a')
  })

  it('opens every one held, in order, not only the last', () => {
    const { result, rerender } = opener(false)
    act(() => {
      result.current.open('a', ref('a', 'a1111111111111111'))
      result.current.open('b', ref('b', 'b2222222222222222'))
    })
    rerender({ ready: true })
    const tabs = tabsOf(result.current.layout)
    expect(tabs).toContain(subagentTabId(ref('a', 'a1111111111111111')))
    expect(tabs).toContain(subagentTabId(ref('b', 'b2222222222222222')))
  })
})
