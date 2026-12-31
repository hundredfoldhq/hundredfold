import { VoiceStore, type VoiceController } from '@/lib/voice/controller'
import { trackCall } from '@/lib/voice/live-call'
import type { VoiceAction } from '@/lib/voice/state'

export type FakeCall = VoiceController & { dispatch: (action: VoiceAction) => void; stopped: number; resumed: number; presses: string[] }

/** A controller on `sessionId` that is already running and tracked as the live call, with no audio or socket behind it. */
export function fakeCall(sessionId: string, mode: 'hands-free' | 'push-to-talk' = 'hands-free'): FakeCall {
  const store = new VoiceStore()
  const call: FakeCall = {
    stopped: 0,
    resumed: 0,
    presses: [],
    dispatch: (action) => store.dispatch(action),
    getSnapshot: () => store.snapshot,
    subscribe: store.subscribe,
    boundSessionId: () => sessionId,
    start: async () => undefined,
    stop: () => { call.stopped += 1; store.dispatch({ type: 'stopped' }) },
    pttDown: () => { call.presses.push('down') },
    pttUp: () => { call.presses.push('up') },
    resumeFromTap: async () => { call.resumed += 1 },
    dismissNotice: () => undefined,
    clearBackground: () => undefined,
    dispose: () => undefined,
  }
  trackCall(call)
  store.dispatch({ type: 'connecting', mode })
  return call
}
