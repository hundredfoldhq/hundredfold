import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useRunningCall } from '@/components/chat/use-voice'
import { isHeld, VoiceControl } from '@/components/chat/voice-control'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import { loneLabelGrowClass, WindowDragSpace } from '@/components/shell/window-chrome/drag-space'
import { dragRegionProps } from '@/components/shell/window-chrome/window-chrome'
import { Waveform } from '@/components/ui/icon'
import { cleanPreview } from '@/lib/clean-preview'
import { raiseNotice } from '@/lib/notices'
import { endLiveCall, useCallOnScreen, useLiveCall, type LiveCall } from '@/lib/voice/live-call'
import type { VoicePhase } from '@/lib/voice/state'
import { useCallChat } from './use-call-chat'
import './live-call-bar.css'

const PHASES: Record<VoicePhase, string> = {
  off: 'Ended', connecting: 'Connecting', listening: 'Listening', hearing: 'Hearing you', thinking: 'Thinking',
  working: 'Working', speaking: 'Speaking', paused: 'Paused', 'user-paused': 'Paused', suspended: 'Paused',
}

/** The chat's own name, for the bar. */
function useCallTitle(sessionId: string | null): string {
  const chat = useCallChat(sessionId)
  return cleanPreview(chat?.title || chat?.employee || '') || (sessionId ? 'Chat' : 'New chat')
}

function LiveCallBar({ call }: { call: LiveCall }) {
  const navigate = useNavigate()
  const voice = useRunningCall(call.controller)
  const title = useCallTitle(call.sessionId)
  const status = voice.state.needsTap ? 'Tap to resume' : PHASES[voice.phase]
  // Held to talk, or waiting for a tap: those need the composer's own control. Otherwise ending is all there is to do.
  const control = isHeld(voice) || voice.state.needsTap || voice.phase === 'user-paused'
  return (
    <div
      role="region"
      aria-label="Voice call"
      data-live-call
      data-state={voice.phase}
      {...dragRegionProps()}
      className="live-call-bar z-40 flex items-end border-b border-[var(--separator)] bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]"
    >
      <div {...dragRegionProps()} className="live-call-row flex h-[var(--live-call-height)] w-full items-center gap-2">
        <button
          type="button"
          data-live-call-open
          disabled={call.sessionId === null}
          onClick={() => { if (call.sessionId) void navigate(sessionPath(call.sessionId)) }}
          className={`${loneLabelGrowClass()} flex h-full min-w-0 cursor-pointer items-center gap-2 border-none bg-transparent p-0 text-left text-inherit disabled:cursor-default`}
        >
          <Waveform className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-footnote font-[var(--weight-semibold)]">{title}</span>
            <span className="block truncate text-caption1 opacity-80" role="status">Voice call · {status}</span>
          </span>
        </button>
        {/* In a window with no title bar of its own this row is one: its empty part moves the window. */}
        <WindowDragSpace />
        {control ? <VoiceControl voice={voice} withEnd={false} /> : null}
        {/* Said in a word: a bare cross would read as putting the bar away. */}
        <button
          type="button"
          data-voice-end
          aria-label="End voice mode"
          onClick={endLiveCall}
          className="h-11 shrink-0 cursor-pointer rounded-full border-none bg-[var(--fill-secondary)] px-4 text-footnote font-[var(--weight-semibold)] text-[var(--system-red)] md:h-9"
        >
          End
        </button>
      </div>
    </div>
  )
}

/** Says why a call ended when its chat was not there to say it. */
function useEndedNotice(call: LiveCall | null, onScreen: boolean): void {
  const last = useRef<{ call: LiveCall; onScreen: boolean } | null>(null)
  useEffect(() => {
    if (call) {
      last.current = { call, onScreen }
      return
    }
    const ended = last.current
    last.current = null
    const error = ended?.call.controller.getSnapshot().error
    if (ended && !ended.onScreen && error) raiseNotice({ title: 'Voice mode ended', description: error, level: 'warning' })
  }, [call, onScreen])
}

/**
 * The signed-in app's hold on the voice call: the bar that shows it away from its chat, and the end of it when this
 * goes, on sign-out or a change of gateway.
 */
export function LiveCallHost() {
  const call = useLiveCall()
  const onScreen = useCallOnScreen()
  useEffect(() => () => endLiveCall(), [])
  useEndedNotice(call, onScreen)
  return call && !onScreen ? <LiveCallBar call={call} /> : null
}
