import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { endLiveCall } from '@/lib/voice/live-call'
import { fakeCall } from '@/test/fake-voice-call'
import { claimCallPin, followCallPin } from '../call-pin'
import { isPinned, pinTab, unpinTab } from '../pinned-tabs'
import { createSplitLayout, emptySplitLayout, groupsOf, openInFocusedGroup, type SplitLayout } from '../split-layout'
import { SPLIT_LAYOUT_STORAGE_KEY, loadSplitLayout, serializeSplitLayout } from '../split-layout-storage'
import { useSplitWorkingSet } from '../use-split-working-set'

const tabs = (layout: SplitLayout) => groupsOf(layout).flatMap((group) => group.tabs)

/** `a` as the preview tab the sidebar opened. */
const browsing = () => openInFocusedGroup(emptySplitLayout(), 'a')

describe('the tab of the chat a call is on', () => {
  it('is pinned for the call, so the next chat opened does not take its place', () => {
    const during = followCallPin(browsing(), 'a')
    expect(isPinned(during, 'a')).toBe(true)
    expect(tabs(openInFocusedGroup(during, 'b'))).toEqual(['a', 'b'])
  })

  it('is unpinned when the call ends, and stays open', () => {
    const after = followCallPin(followCallPin(browsing(), 'a'), null)
    expect(isPinned(after, 'a')).toBe(false)
    expect(tabs(after)).toEqual(['a'])
    expect(after.callPin).toBeUndefined()
  })

  it('stays pinned when the person had pinned it before the call', () => {
    const after = followCallPin(followCallPin(pinTab(browsing(), 'a'), 'a'), null)
    expect(isPinned(after, 'a')).toBe(true)
  })

  it('is not pinned again after the person unpins it during the call', () => {
    const during = followCallPin(browsing(), 'a')
    const unpinned = unpinTab(claimCallPin(during, 'a'), 'a')
    expect(isPinned(followCallPin(unpinned, 'a'), 'a')).toBe(false)
  })

  it('keeps a pin the person added back during the call', () => {
    const during = followCallPin(browsing(), 'a')
    const theirs = pinTab(unpinTab(claimCallPin(during, 'a'), 'a'), 'a')
    expect(isPinned(followCallPin(theirs, null), 'a')).toBe(true)
  })

  it('hands the pin on when the call moves to another chat', () => {
    const both = openInFocusedGroup(followCallPin(browsing(), 'a'), 'b')
    const moved = followCallPin(both, 'b')
    expect(moved.pinned).toEqual(['b'])
    expect(followCallPin(moved, null).pinned).toEqual([])
  })

  it('waits for the tab of a chat that has none yet', () => {
    const waiting = followCallPin(browsing(), 'new')
    expect(waiting.pinned).toEqual([])
    expect(followCallPin(openInFocusedGroup(waiting, 'new'), 'new').pinned).toEqual(['new'])
  })
})

describe('the stored layout and a running call', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(() => { act(() => endLiveCall()) })

  it('pins the tab while the call runs and unpins it when it ends', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }]))
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('a') })
    expect(result.current.split.layout.pinned).toEqual(['a'])
    expect(loadSplitLayout(window.localStorage).callPin).toEqual({ tabId: 'a', added: true })

    act(() => call.stop())
    expect(result.current.split.layout.pinned).toEqual([])
  })

  it('leaves the pin off once the person takes it off', () => {
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }]))
    act(() => { fakeCall('a') })
    act(() => result.current.split.unpin('a'))
    expect(result.current.split.layout.pinned).toEqual([])
  })

  it('takes the call pin off after a reload, which ended the call', () => {
    const left = followCallPin(createSplitLayout(['a'], 'a'), 'a')
    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, serializeSplitLayout(left))
    const { result } = renderHook(() => useSplitWorkingSet('a', [{ id: 'a' }]))
    expect(result.current.split.layout.pinned).toEqual([])
  })
})
