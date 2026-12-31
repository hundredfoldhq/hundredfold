import { useEffect, useRef, useState, useCallback } from 'react'
import { formatDuration } from '@/lib/utils'
import { errorFields, voiceLog } from '@/lib/voice-log'

interface VoiceMessageProps {
  src: string
  duration: number
  waveform: number[]
  isUser: boolean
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
function useProbedDuration(src: string, stored: number): [number, (seconds: number) => void] {
  const [probed, setProbed] = useState<{ src: string; seconds: number } | null>(null)
  const note = useCallback((seconds: number) => {
    if (usableDuration(seconds)) setProbed({ src, seconds })
  }, [src])

  useEffect(() => {
    if (usableDuration(stored)) return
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
    probe.src = src
    return release
  }, [src, stored, note])

  const fromFile = probed?.src === src ? probed.seconds : 0
  return [usableDuration(stored) ? stored : fromFile, note]
}

export function VoiceMessage({ src, duration, waveform, isUser }: VoiceMessageProps) {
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
  const [length, noteDuration] = useProbedDuration(src, duration)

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

  const ensureAudio = useCallback(() => {
    if (audioRef.current) return audioRef.current
    const audio = new Audio(src)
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
  }, [src, noteDuration])

  useEffect(() => cleanupAudio, [cleanupAudio, src])

  const toggle = useCallback(() => {
    if (playing) {
      audioRef.current?.pause()
    } else {
      const audio = ensureAudio()
      audio.play().catch((error: unknown) => {
        voiceLog.warn('voice_message_play_failed', { media_error: audio.error?.code, ready_state: audio.readyState, network_state: audio.networkState, ...errorFields(error) })
      })
    }
  }, [ensureAudio, playing])

  const bars = waveform.length > 0 ? waveform : Array(50).fill(0.1)

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      padding: 'var(--space-3) var(--space-4)',
      borderRadius: 'var(--radius-lg)',
      background: isUser ? 'var(--accent)' : 'var(--surface-secondary)',
      border: 'none',
      boxShadow: 'none',
      maxWidth: 280,
      minWidth: 200,
    }}>
      {/* Play/Pause button */}
      <button
        onClick={toggle}
        aria-label={playing ? 'Pause' : 'Play'}
        style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          background: isUser ? 'color-mix(in srgb, var(--accent-contrast) 15%, transparent)' : 'var(--fill-secondary)',
          border: 'none',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          color: isUser ? 'var(--accent-contrast)' : 'var(--text-primary)',
        }}
      >
        {playing ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="4" width="4" height="16" rx="1" />
            <rect x="14" y="4" width="4" height="16" rx="1" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
            <polygon points="6,4 20,12 6,20" />
          </svg>
        )}
      </button>

      {/* Waveform bars */}
      <div style={{
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        height: 28,
      }}>
        {bars.map((amp, i) => {
          const barProgress = i / bars.length
          const isPlayed = barProgress <= progress
          return (
            <div
              key={i}
              style={{
                width: 3,
                borderRadius: 9999,
                height: `${Math.max(4, amp * 24)}px`,
                background: isUser
                  ? (isPlayed ? 'color-mix(in srgb, var(--accent-contrast) 70%, transparent)' : 'color-mix(in srgb, var(--accent-contrast) 25%, transparent)')
                  : (isPlayed ? 'var(--accent)' : 'var(--fill-primary)'),
                transition: 'background 100ms ease',
                // The bars give up width to stay inside the player.
                minWidth: 0,
                flexShrink: 1,
              }}
            />
          )
        })}
      </div>

      {/* Duration label */}
      <span style={{
        fontSize: 'var(--text-caption2)',
        color: isUser ? 'color-mix(in srgb, var(--accent-contrast) 60%, transparent)' : 'var(--text-tertiary)',
        fontVariantNumeric: 'tabular-nums',
        flexShrink: 0,
        minWidth: 28,
        textAlign: 'right',
      }}>
        {clipTimeLabel(playing, currentTime, length)}
      </span>
    </div>
  )
}
