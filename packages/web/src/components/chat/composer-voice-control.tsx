import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { showingCall, useLiveCall } from '@/lib/voice/live-call'
import { usePaneShownDoc, usePaneTabId } from './pane-tabs-context'
import type { UseVoice } from './use-voice'
import { VoiceControl } from './voice-control'

/** Marks the call as shown for as long as `ref` can be seen: a folded pane or a hidden thread does not count. */
function useShowsCall(ref: RefObject<HTMLElement | null>, showing: boolean, onHidden: () => void): void {
  const hidden = useRef(onHidden)
  hidden.current = onHidden
  useLayoutEffect(() => {
    const node = ref.current
    if (!showing || !node) return
    let release: (() => void) | null = null
    const set = (seen: boolean) => {
      if (seen) release ??= showingCall()
      else { release?.(); release = null; hidden.current() }
    }
    set(true)
    if (typeof IntersectionObserver === 'undefined') return () => set(false)
    const observer = new IntersectionObserver((entries) => set(entries[entries.length - 1]!.isIntersecting))
    observer.observe(node)
    return () => { observer.disconnect(); set(false) }
  }, [ref, showing])
}

/** The composer's voice control. While it shows the running call, the app needs no call bar. */
export function ComposerVoiceControl({ voice, sessionId }: { voice: UseVoice; sessionId: string | null }) {
  const ref = useRef<HTMLDivElement>(null)
  const call = useLiveCall()
  // A page or document tab lies over the chat without unmounting it.
  const covered = usePaneShownDoc(usePaneTabId(sessionId)) !== null
  // Folded away or covered with the button held: it cannot be let go of there, so the talk ends.
  useShowsCall(ref, !covered && call !== null && call.controller === voice.controller, () => voice.controller?.pttUp())
  useEffect(() => { if (covered) voice.controller?.pttUp() }, [covered, voice.controller])
  return (
    <div ref={ref} className="flex shrink-0">
      <VoiceControl voice={voice} />
    </div>
  )
}
