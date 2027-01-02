import { Button } from '@/components/ui/button'
import { Pause, Play } from '@/components/ui/icon'
import { useEffect, useRef, useState, useCallback, type RefObject } from 'react'
import { loadsThroughTransport, useGatewayMediaSrc } from '@/lib/use-gateway-media-src'
import { formatDuration } from '@/lib/utils'
import { errorFields, voiceLog } from '@/lib/voice-log'

interface VoiceMessageProps {
  src: string
  duration: number
  waveform: number[]
}

const usableDuration = (seconds: number) => Number.isFinite(seconds) && seconds > 0

/** Elapsed time while playing, else the clip's length, or a blank while that is unknown. */
function clipTimeLabel(playing: boolean, elapsed: number, length: number): string {
  if (playing) return formatDuration(elapsed)
  return length > 0 ? formatDuration(length) : '-:--'
}

/**
 * The clip's length as the file itself states it, for an attachment stored without
 * one. The probe reads the metadata only and lets the file go again, so a long chat
 * does not hold a media player per clip.
 */
function useProbedDuration(src: string, playable: string | undefined, stored: number): [number, (seconds: number) => void] {
  const [probed, setProbed] = useState<{ src: string; seconds: number } | null>(null)
  const note = useCallback((seconds: number) => {
    if (usableDuration(seconds)) setProbed({ src, seconds })
  }, [src])

  useEffect(() => {
    if (usableDuration(stored) || !playable) return
    const probe = new Audio()
    const release = () => {
      probe.removeEventListener('loadedmetadata', onMetadata)
      probe.removeEventListener('error', release)
      probe.removeAttribute('src')
      probe.load()
    }
    const onMetadata = () => {
      note(probe.duration)
      release()
    }
    probe.addEventListener('loadedmetadata', onMetadata)
    probe.addEventListener('error', release)
    probe.preload = 'metadata'
    probe.src = playable
    return release
  }, [playable, stored, note])

  const fromFile = probed?.src === src ? probed.seconds : 0
  return [usableDuration(stored) ? stored : fromFile, note]
}

/** True from the first time `element` is on screen, while the player shows the same clip. */
function useSeen(element: RefObject<HTMLElement | null>, src: string, watch: boolean): boolean {
  const [seen, setSeen] = useState<string>()
  useEffect(() => {
    const node = element.current
    if (!watch || !node) return
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(src)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      setSeen(src)
      observer.disconnect()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [element, src, watch])
  return seen === src
}

/**
 * The address the media element can load. A browser takes the gateway's own. The desktop and mobile apps have
 * to fetch the whole clip through their transport, so they do it only when Play is pressed, or, for a clip
 * stored without a length, when its player comes on screen: a long chat does not download every clip it holds.
 */
function useClipSource(src: string, stored: number, player: RefObject<HTMLElement | null>) {
  const viaTransport = loadsThroughTransport(src)
  const seen = useSeen(player, src, viaTransport && !usableDuration(stored))
  const [asked, setAsked] = useState<{ src: string; attempt: number }>()
  const pressed = asked?.src === src ? asked : undefined
  const attempt = pressed?.attempt ?? 0
  const media = useGatewayMediaSrc(!viaTransport || seen || pressed ? src : undefined, attempt)
  const load = () => setAsked({ src, attempt: media.failed ? attempt + 1 : attempt })
  return { ...media, load }
}

export function VoiceMessage({ src, duration, waveform }: VoiceMessageProps) {
  const playerRef = useRef<HTMLDivElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const listenersRef = useRef<{
    onTimeUpdate: () => void
    onEnded: () => void
    onPause: () => void
    onPlay: () => void
    onDurationChange: () => void
  } | null>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0) // 0-1
  const [currentTime, setCurrentTime] = useState(0)
  const { src: playable, failed, load } = useClipSource(src, duration, playerRef)
  const [length, noteDuration] = useProbedDuration(src, playable, duration)
  /** The clip Play was pressed on before its bytes had arrived. */
  const [waiting, setWaiting] = useState<string>()
  const loading = waiting === src

  const cleanupAudio = useCallback(() => {
    const audio = audioRef.current
    const listeners = listenersRef.current
    if (!audio) return
    if (listeners) {
      audio.removeEventListener('timeupdate', listeners.onTimeUpdate)
      audio.removeEventListener('ended', listeners.onEnded)
      audio.removeEventListener('pause', listeners.onPause)
      audio.removeEventListener('play', listeners.onPlay)
      audio.removeEventListener('durationchange', listeners.onDurationChange)
    }
    audio.pause()
    audio.src = ''
    audioRef.current = null
    listenersRef.current = null
  }, [])

  const ensureAudio = useCallback((source: string) => {
    if (audioRef.current) return audioRef.current
    const audio = new Audio(source)
    audio.preload = 'none'
    audioRef.current = audio

    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime)
      if (usableDuration(audio.duration)) setProgress(audio.currentTime / audio.duration)
    }
    const onEnded = () => {
      voiceLog.info('voice_message_ended', { played_s: audio.currentTime, duration_s: Number.isFinite(audio.duration) ? audio.duration : null })
      setPlaying(false)
      setProgress(0)
      setCurrentTime(0)
    }
    const onPause = () => setPlaying(false)
    const onPlay = () => setPlaying(true)
    // A browser that would not load the metadata before a gesture states it here.
    const onDurationChange = () => noteDuration(audio.duration)

    audio.addEventListener('timeupdate', onTimeUpdate)
    audio.addEventListener('ended', onEnded)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('play', onPlay)
    audio.addEventListener('durationchange', onDurationChange)
    listenersRef.current = { onTimeUpdate, onEnded, onPause, onPlay, onDurationChange }

    return audio
  }, [noteDuration])

  useEffect(() => cleanupAudio, [cleanupAudio, playable])

  const play = useCallback((source: string) => {
    const audio = ensureAudio(source)
    audio.play().catch((error: unknown) => {
      voiceLog.warn('voice_message_play_failed', { media_error: audio.error?.code, ready_state: audio.readyState, network_state: audio.networkState, ...errorFields(error) })
    })
  }, [ensureAudio])

  useEffect(() => {
    if (!loading || (!playable && !failed)) return
    setWaiting(undefined)
    if (playable) play(playable)
    else voiceLog.warn('voice_message_load_failed')
  }, [loading, playable, failed, play])

  const toggle = () => {
    if (playing) audioRef.current?.pause()
    else if (playable) play(playable)
    else if (loading) setWaiting(undefined)
    else {
      setWaiting(src)
      load()
    }
  }

  const bars = waveform.length > 0 ? waveform : Array(50).fill(0.1)

  return (
    <div ref={playerRef} className="flex min-w-[200px] max-w-[280px] items-center gap-[var(--space-2)] rounded-[var(--radius-lg)] bg-surface-secondary py-[var(--space-2)] pl-[var(--space-2)] pr-[var(--space-4)]">
      <Button size="icon-sm" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} aria-busy={loading} className={`max-md:size-11 ${loading ? 'opacity-50' : ''}`}>
        {playing ? <Pause aria-hidden="true" className="size-3.5" /> : <Play aria-hidden="true" className="size-3.5" />}
      </Button>

      {/* Waveform bars. They give up width to stay inside the player. */}
      <div className="flex h-7 min-w-0 flex-1 items-center gap-px overflow-hidden">
        {bars.map((amp, i) => (
          <div
            key={i}
            className={`w-[3px] min-w-0 shrink rounded-full transition-colors duration-100 ${i / bars.length <= progress ? 'bg-[var(--accent)]' : 'bg-[color-mix(in_oklab,var(--foreground)_22%,transparent)]'}`}
            style={{ height: `${Math.max(4, amp * 24)}px` }}
          />
        ))}
      </div>

      <span className="min-w-7 shrink-0 text-right text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">
        {clipTimeLabel(playing, currentTime, length)}
      </span>
    </div>
  )
}
