import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VoiceMessage } from '../voice-message'
import { installGatewayTransport } from '@/lib/gateway-transport'
import { mediaResponse } from '@/test/media-response'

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

/** Never reports anything until the test scrolls the player into view. */
class FakeObserver {
  static made: FakeObserver[] = []
  disconnect = vi.fn()
  observe = vi.fn()
  constructor(private report: (entries: { isIntersecting: boolean }[]) => void) {
    FakeObserver.made.push(this)
  }
  scrollIntoView() {
    act(() => this.report([{ isIntersecting: true }]))
  }
}

describe('VoiceMessage in the desktop and mobile apps', () => {
  const request = vi.fn(async (_path: string) => mediaResponse('audio/wav'))
  let restore: () => void
  let blobs = 0
  /** Each test names its own clip: fetched bytes are cached by address. */
  let clip = 0
  const nextClip = () => `/api/files/clip-${++clip}`

  beforeEach(() => {
    request.mockReset()
    request.mockImplementation(async () => mediaResponse('audio/wav'))
    vi.stubGlobal('Audio', FakeAudio)
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:shell/${++blobs}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    restore = installGatewayTransport({
      profile: { id: 'native-test', origin: 'https://gateway.test' },
      httpUrl: (path) => `https://gateway.test${path}`,
      socketUrl: (path) => `wss://gateway.test${path}`,
      openSocket: () => { throw new Error('unused') },
      request,
      navigate: () => {},
    })
  })

  afterEach(() => {
    restore()
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    FakeAudio.made = []
    FakeObserver.made = []
  })

  const renderClip = (src: string, duration: number) =>
    render(<VoiceMessage src={src} duration={duration} waveform={[]} isUser={false} />)
  const press = () => fireEvent.click(screen.getByRole('button', { name: 'Play' }))

  it('fetches a clip with a known length only when Play is pressed, then plays the blob', async () => {
    const src = nextClip()
    renderClip(src, 12)
    expect(FakeObserver.made).toHaveLength(0)
    expect(request).not.toHaveBeenCalled()

    press()

    expect(screen.getByRole('button', { name: 'Play' }).getAttribute('aria-busy')).toBe('true')
    await waitFor(() => expect(FakeAudio.made).toHaveLength(1))
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toBe(src)
    expect(FakeAudio.made[0].src).toMatch(/^blob:shell\//)
    expect(FakeAudio.made[0].play).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Play' }).getAttribute('aria-busy')).toBe('false')
  })

  it('reads a missing length through the transport once the player is on screen, without playing', async () => {
    renderClip(nextClip(), 0)
    expect(request).not.toHaveBeenCalled()
    expect(FakeAudio.made).toHaveLength(0)

    FakeObserver.made[0].scrollIntoView()

    await waitFor(() => expect(FakeAudio.made).toHaveLength(1))
    const [probe] = FakeAudio.made
    expect(probe.src).toMatch(/^blob:shell\//)
    probe.reads(7)
    expect(screen.getByText('0:07')).toBeTruthy()
    expect(probe.play).not.toHaveBeenCalled()
  })

  it('does not start a clip whose Play was pressed again while it was loading', async () => {
    let arrive: (response: Response) => void = () => {}
    request.mockImplementation(() => new Promise<Response>((resolve) => { arrive = resolve }))
    renderClip(nextClip(), 12)

    press()
    press()
    await act(async () => arrive(mediaResponse('audio/wav')))

    expect(FakeAudio.made).toHaveLength(0)
    press()
    expect(FakeAudio.made[0].play).toHaveBeenCalledTimes(1)
  })

  it('fetches again when Play is pressed after a failed load', async () => {
    request.mockImplementationOnce(async () => new Response('', { status: 503 }))
    renderClip(nextClip(), 12)

    press()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' }).getAttribute('aria-busy')).toBe('false'))
    expect(FakeAudio.made).toHaveLength(0)

    press()
    await waitFor(() => expect(FakeAudio.made).toHaveLength(1))
    expect(request).toHaveBeenCalledTimes(2)
    expect(FakeAudio.made[0].play).toHaveBeenCalledTimes(1)
  })
})
