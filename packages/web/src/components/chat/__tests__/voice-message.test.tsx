import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { VoiceMessage } from '../voice-message'

describe('VoiceMessage lazy audio', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('does not construct an Audio element until playback starts', () => {
    const addEventListener = vi.fn()
    const removeEventListener = vi.fn()
    const pause = vi.fn()
    const play = vi.fn(() => Promise.resolve())
    const AudioMock = vi.fn(function MockAudio(this: {
      addEventListener: typeof addEventListener
      removeEventListener: typeof removeEventListener
      pause: typeof pause
      play: typeof play
      currentTime: number
      duration: number
      src: string
    }, src?: string) {
      this.addEventListener = addEventListener
      this.removeEventListener = removeEventListener
      this.pause = pause
      this.play = play
      this.currentTime = 0
      this.duration = 0
      this.src = src ?? ''
    })
    vi.stubGlobal('Audio', AudioMock)

    render(<VoiceMessage src="/api/files/voice.m4a" duration={12} waveform={[0.2, 0.5]} isUser={false} />)

    expect(AudioMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Play' }))

    expect(AudioMock).toHaveBeenCalledWith('/api/files/voice.m4a')
    expect(play).toHaveBeenCalled()
  })
})

/** Stands in for the media element: events fire when the test says the file was read. */
class FakeAudio extends EventTarget {
  static made: FakeAudio[] = []
  src = ''
  preload = ''
  duration = NaN
  currentTime = 0
  load = vi.fn()
  pause = vi.fn()
  play = vi.fn(() => Promise.resolve())
  constructor(src = '') {
    super()
    this.src = src
    FakeAudio.made.push(this)
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = ''
  }
  reads(seconds: number, event = 'loadedmetadata') {
    this.duration = seconds
    act(() => void this.dispatchEvent(new Event(event)))
  }
}

describe('VoiceMessage clip stored without a length', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    FakeAudio.made = []
  })

  const renderClip = (duration = 0) => {
    vi.stubGlobal('Audio', FakeAudio)
    return render(<VoiceMessage src="/api/files/reply" duration={duration} waveform={[]} isUser={false} />)
  }

  it('reads the length from the file, then lets the file go', () => {
    renderClip()
    const [probe] = FakeAudio.made
    expect(probe.preload).toBe('metadata')
    expect(probe.src).toBe('/api/files/reply')
    expect(screen.getByText('-:--')).toBeTruthy()

    probe.reads(7.4)

    expect(screen.getByText('0:07')).toBeTruthy()
    expect(probe.src).toBe('')
    expect(probe.play).not.toHaveBeenCalled()
  })

  it('takes the length from playback when the probe could not read it', () => {
    renderClip()
    act(() => void FakeAudio.made[0].dispatchEvent(new Event('error')))
    expect(screen.getByText('-:--')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    const playback = FakeAudio.made[1]
    playback.reads(65, 'durationchange')

    expect(screen.getByText('1:05')).toBeTruthy()
  })

  it('counts up while playing a file that states no finite length', () => {
    renderClip()
    FakeAudio.made[0].reads(Infinity)
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    const playback = FakeAudio.made[1]
    playback.duration = Infinity
    act(() => void playback.dispatchEvent(new Event('play')))
    playback.currentTime = 3.2
    act(() => void playback.dispatchEvent(new Event('timeupdate')))

    expect(screen.getByText('0:03')).toBeTruthy()
  })

  it('leaves a stored length alone and does not probe', () => {
    renderClip(12)
    expect(FakeAudio.made).toHaveLength(0)
    expect(screen.getByText('0:12')).toBeTruthy()
  })
})
