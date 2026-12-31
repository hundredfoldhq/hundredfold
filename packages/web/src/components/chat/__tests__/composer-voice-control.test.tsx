import { act, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { endLiveCall, useCallOnScreen } from '@/lib/voice/live-call'
import { fakeCall } from '@/test/fake-voice-call'
import { ComposerVoiceControl } from '../composer-voice-control'
import { INITIAL_VOICE_STATE } from '@/lib/voice/state'
import type { UseVoice } from '../use-voice'

const voiceFor = (controller: UseVoice['controller']): UseVoice => ({
  enabled: true, unavailable: null, installing: null, mode: 'hands-free', state: INITIAL_VOICE_STATE, phase: 'listening',
  controller, inShell: false, chip: null, note: null, showNote: () => undefined, onTap: () => undefined,
})

/** Stands in for the browser's observer; `see` reports the control as scrolled, folded or shown. */
function stubObserver() {
  const watching: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { watching.push(callback) }
    observe() {}
    disconnect() {}
  })
  return (isIntersecting: boolean) => act(() => { for (const report of watching) report([{ isIntersecting }]) })
}

afterEach(() => { act(() => endLiveCall()); vi.unstubAllGlobals() })

describe('ComposerVoiceControl', () => {
  it('counts as showing the call only while it can be seen, and not once it is gone', () => {
    const see = stubObserver()
    const onScreen = renderHook(() => useCallOnScreen())
    let call!: ReturnType<typeof fakeCall>
    act(() => { call = fakeCall('s1') })
    const view = render(<ComposerVoiceControl voice={voiceFor(call)} sessionId="s1" />)
    expect(onScreen.result.current).toBe(true)
    see(false)
    expect(onScreen.result.current).toBe(false)
    see(true)
    expect(onScreen.result.current).toBe(true)
    view.unmount()
    expect(onScreen.result.current).toBe(false)
  })

  it('shows nothing of the call for another chat\'s control', () => {
    const onScreen = renderHook(() => useCallOnScreen())
    act(() => { fakeCall('s1') })
    render(<ComposerVoiceControl voice={voiceFor(null)} sessionId="s2" />)
    expect(onScreen.result.current).toBe(false)
  })
})
