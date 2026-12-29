import { VOICE_AUDIO_HEADER_BYTES, VOICE_INPUT_SAMPLE_RATE, VOICE_OUTPUT_SAMPLE_RATE, type VoiceClientFrame, type VoiceCueSettings, type VoiceMode, type VoiceOnsetSettings, type VoiceServerFrame } from "@hundredfold/gateway-events"
import { contextFields, errorFields, traceContextState, voiceLog, voiceNow } from "@/lib/voice-log"
import { startCapture, requestMicrophone } from "./capture-worklet"
import { nativeBridge } from "@/platform/native-bridge"
import { DEFAULT_CUE_SETTINGS, START_CUE_TAIL_MS, VoiceCuePlayer, wantedCue, type CueAudioContext, type CueInputs, type VoiceAlert, type VoiceCuePlayerLike } from "./cues"
import { VoiceStore, dropHandoff, type VoiceController, type VoiceSessionStarter } from "./controller"
import { OnsetDetector } from "./onset"
import { rms } from "./pcm"
import { VoicePlayer } from "./player"
import { Reconnector, browserNetworkSource, isLostClose, watchNetwork, type NetworkSource } from "./reconnect"
import { VOICE_RECONNECTING_CLOSE, VoiceSocket, type VoiceAudioChunk, type VoiceSocketClose, type VoiceSocketHandlers } from "./socket"
import {
  installMediaSession,
  SuspendWatcher,
  type MediaSessionLike,
  type SuspendContext,
  type SuspendDocument,
  type SuspendTrack,
} from "./suspend"
import { GAVE_UP_MESSAGE, type VoiceAction, type VoiceUiState } from "./state"
import { SeqTracker, SegmentTrace } from "./trace"
import { ScreenWakeLock, type WakeLockLike } from "./wake-lock"

export interface VoiceAudioContext extends CueAudioContext, SuspendContext {
  resume(): Promise<void>
  close(): Promise<void>
}

export interface VoiceSocketLike {
  readonly isOpen: boolean
  send(frame: VoiceClientFrame): boolean
  sendAudio(pcm: Int16Array): boolean
  /** Asks whether the connection is alive; nothing at all coming back in time is a lost connection. */
  ping(id: number): boolean
  close(code?: number, reason?: string): void
}

export interface VoicePlayerLike {
  beginSegment(segmentId: number): void
  enqueue(segmentId: number, pcm: Int16Array): void
  endSegment(segmentId: number): void
  isActive(): boolean
  flush(): { segmentId: number | null; playedMs: number } | null
  dispose(): void
}

export interface VoiceTrack extends SuspendTrack {
  readonly readyState: string
}

export interface VoiceCaptureHandle {
  readonly track: VoiceTrack | null
  stop(): void
}

/** Everything the session touches in the outside world, so tests can script it. */
export interface BrowserVoiceDeps {
  /** `resume`: open with `?resume=1`, to take back a conversation whose connection was lost. */
  openSocket(sessionId: string, handlers: VoiceSocketHandlers, mode: VoiceMode, resume?: boolean): VoiceSocketLike
  /** Ends the conversation the gateway kept for a pause, unless another tab or device is using it now. */
  endSuspended?(sessionId: string): void
  createContext(): VoiceAudioContext
  requestMicrophone(): Promise<MediaStream>
  startCapture(ctx: VoiceAudioContext, stream: MediaStream, onFrame: (pcm: Int16Array) => void): Promise<VoiceCaptureHandle>
  createPlayer(ctx: VoiceAudioContext, onPlayed: (segmentId: number) => void): VoicePlayerLike
  createCuePlayer(ctx: VoiceAudioContext): VoiceCuePlayerLike
  doc: SuspendDocument
  mediaSession?: MediaSessionLike
  /** `navigator.wakeLock`, where the browser has one. */
  wakeLock?: WakeLockLike
  createMediaMetadata?: () => unknown
  /**
   * A silent looping element that holds the page's audio focus, which is what lets a phone route its lock screen and
   * headset buttons to the media session of a page that only plays Web Audio. Started inside a tap or a media action.
   */
  createKeepAlive?: () => MediaKeepAlive
  /** Where the browser reports a network change; defaults to `window` and `navigator.connection`. */
  network?: NetworkSource
  now(): number
}

export interface MediaKeepAlive {
  play(): void
  pause(): void
  dispose(): void
}

export interface BrowserVoiceOptions {
  /** The chat, or how to create one when the control is on a new chat. */
  sessionId: string | VoiceSessionStarter
  mode: VoiceMode
  /** `bargeIn.enabled` from the voice config. */
  bargeIn: boolean
}

/** How long to wait for an AudioContext to run again before asking for a tap. */
const CONTEXT_RESUME_WAIT_MS = 300

/** How long a microphone request made without a tap may take before the tap is asked for instead. */
const MICROPHONE_REACQUIRE_WAIT_MS = 2_000

/** How long a pause holds the microphone: the gateway forgets a paused attachment after about this long, so the page lets go too. */
export const PAUSE_HOLD_MS = 10 * 60_000

/**
 * The close code of a pause the user asked for. It is not an ending code, so the gateway keeps the attachment for its
 * suspend window and holds the replies that finish meanwhile, to play them when voice mode carries on.
 */
export const USER_PAUSE_CLOSE = 4000

/** How long after cutting off a resume that was still connecting the goodbye for the kept conversation waits. */
export const RESUME_CUT_GRACE_MS = 1_500

/** How long after a chime's last note the audio context stays open, so its tail is not cut by the close. */
const ALERT_TAIL_MS = 100

/** How long a cut segment's id is remembered, so its late audio is logged at debug too. */
const CUT_MEMORY_MS = 30_000

export function defaultBrowserDeps(): BrowserVoiceDeps {
  return {
    openSocket: (sessionId, handlers, mode, resume) => VoiceSocket.open(sessionId, handlers, { mode, resume }),
    endSuspended: (sessionId) => VoiceSocket.endSuspended(sessionId),
    createContext: () => new AudioContext({ latencyHint: "interactive" }) as unknown as VoiceAudioContext,
    requestMicrophone: () => requestMicrophone(),
    startCapture: (ctx, stream, onFrame) => startCapture(ctx as unknown as AudioContext, stream, onFrame),
    createPlayer: (ctx, onPlayed) => new VoicePlayer(ctx, { onPlayed }),
    createCuePlayer: (ctx) => new VoiceCuePlayer(ctx),
    doc: document,
    mediaSession: typeof navigator !== "undefined" && "mediaSession" in navigator ? (navigator.mediaSession as unknown as MediaSessionLike) : undefined,
    wakeLock: typeof navigator !== "undefined" && "wakeLock" in navigator ? (navigator.wakeLock as unknown as WakeLockLike) : undefined,
    createMediaMetadata: () => new MediaMetadata({ title: "Voice mode is on", artist: "Hundredfold" }),
    createKeepAlive: () => silentKeepAlive(),
    network: browserNetworkSource(),
    now: () => Date.now(),
  }
}

/**
 * Twelve seconds of 8 kHz silence as a WAV file. Some browsers do not treat a clip of a second or two as media worth
 * routing headset buttons to, so the loop is long enough to count as playing something.
 */
function silentWavUrl(): string {
  const samples = 8000 * 12
  const bytes = new Uint8Array(44 + samples).fill(0x80)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)) }
  text(0, "RIFF"); view.setUint32(4, 36 + samples, true); text(8, "WAVE"); text(12, "fmt ")
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true)
  text(36, "data"); view.setUint32(40, samples, true)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:audio/wav;base64,${btoa(binary)}`
}

function silentKeepAlive(): MediaKeepAlive {
  const element = new Audio(silentWavUrl())
  element.loop = true
  return {
    play: () => { void element.play().catch(() => undefined) },
    pause: () => element.pause(),
    dispose: () => { element.pause(); element.removeAttribute("src"); element.load() },
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop()
}

/** The cue player and the audio context are let go, after `lingerMs` where a sound just started is to be heard out. */
function releaseAudio(cues: VoiceCuePlayerLike | null, ctx: VoiceAudioContext | null, lingerMs: number): void {
  const release = () => {
    cues?.dispose()
    if (ctx) void ctx.close().catch(() => undefined)
  }
  if (lingerMs > 0) setTimeout(release, lingerMs)
  else release()
}

/** Where the desktop app's microphone switch is, by OS: a refusal there is the system's, so the person is sent to it. */
const DESKTOP_MICROPHONE_SETTINGS = new Map([
  ["macos", "System Settings > Privacy & Security > Microphone"],
  ["windows", "Settings > Privacy & security > Microphone"],
])

/** The platforms of the desktop app. A shell that does not say which it is predates the mobile shells, so it is a desktop one. */
export function isDesktopShell(platform: string | undefined): boolean {
  return platform === undefined || platform === "macos" || platform === "windows" || platform === "linux"
}

/** What a refused microphone means in the desktop app, and what to do about it. */
function desktopDeniedMessage(platform: string | undefined): string {
  const where = platform ? DESKTOP_MICROPHONE_SETTINGS.get(platform) : undefined
  const fix = where ? `allow it in ${where}` : "allow it in your system's sound or privacy settings"
  return `The system did not give Hundredfold the microphone: ${fix}, then tap the voice button to try again.`
}

function microphoneMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ""
  if (name === "NotAllowedError" || name === "SecurityError") {
    const bridge = nativeBridge()
    return bridge && isDesktopShell(bridge.platform) ? desktopDeniedMessage(bridge.platform) : "Microphone permission was denied."
  }
  if (name === "NotFoundError") return "No microphone was found."
  return error instanceof Error && error.message ? `Microphone unavailable: ${error.message}` : "Microphone unavailable."
}

/**
 * Voice mode in a browser: microphone → worklet → socket up, socket → player
 * down, with the onset detector between them so speech over playback stops it
 * at once. One instance serves one tap-to-tap run on one chat.
 */
export class BrowserVoiceSession implements VoiceController {
  private readonly store = new VoiceStore()
  private ctx: VoiceAudioContext | null = null
  private socket: VoiceSocketLike | null = null
  private player: VoicePlayerLike | null = null
  private capture: VoiceCaptureHandle | null = null
  private watcher: SuspendWatcher | null = null
  private detector: OnsetDetector | null = null
  private cuePlayer: VoiceCuePlayerLike | null = null
  private mediaSession: ReturnType<typeof installMediaSession> | null = null
  /** When the user paused voice mode, while it is paused. */
  private pausedAt: number | null = null
  /** When the pause being resumed began, until the gateway is ready again: a press meanwhile pauses again rather than ending voice mode. */
  private resumingFrom: number | null = null
  /** Names the socket whose frames count: bumped on every open and every pause, so a socket let go of is not heard from again. */
  private socketSeq = 0
  private pauseTimer: ReturnType<typeof setTimeout> | null = null
  private keepAlive: MediaKeepAlive | null = null
  private wakeLock: ScreenWakeLock | null = null
  private closing = false
  /** Bumped on every start and every teardown; an await that resumes under a different value belongs to a run that is over. */
  private generation = 0
  private talking = false
  private pendingResumeMs: number | null = null
  /** The start cue (three beeps) sounds once per start: not again on a reconnect after a suspension. */
  private startCueDone = false
  /** Until this time the microphone is not sent up and not fed to the detector: the start cue is playing, and may leak into it. */
  private uplinkMutedUntil = 0
  private session: string | null
  /** Gets a lost connection back: the attempts, their timing and the give-up. */
  private readonly reconnector = new Reconnector({
    openAttempt: () => this.openSocket(this.session as string, true),
    dropAttempt: () => this.letGoOfSocket(),
    giveUp: () => this.giveUp(),
  })
  /** The gateway's `ready` said it answers `ping`. */
  private pingSupported = false
  private pingId = 0
  /**
   * The `lost` chime has sounded for the outage still open: a reconnect restarted by a suspension does not sound it
   * again. The outage is over when the gateway is `ready` again, by any path (an attempt, or a tap after the attempts
   * were given up to the suspension).
   */
  private lostAnnounced = false
  private stopNetwork: (() => void) | null = null
  // Diagnostics only: none of this feeds back into behaviour.
  private runStartedAt = 0
  private onset: VoiceOnsetSettings | null = null
  private readonly traces = new Map<number, SegmentTrace>()
  private readonly audioSeq = new SeqTracker()
  /** Segments a local barge-in or a stop_playback just cut, by when: their in-flight audio is expected, not a fault. */
  private readonly cutAt = new Map<number, number>()
  private stopContextTrace: (() => void) | null = null
  private pttAt = 0

  constructor(
    private readonly options: BrowserVoiceOptions,
    private readonly deps: BrowserVoiceDeps = defaultBrowserDeps(),
  ) {
    this.session = typeof options.sessionId === "string" ? options.sessionId : null
  }

  boundSessionId = (): string | null => this.session

  getSnapshot = (): VoiceUiState => this.store.snapshot
  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  start(): Promise<void> {
    if (this.store.snapshot.status !== "off") return Promise.resolve()
    this.apply({ type: "connecting", mode: this.options.mode })
    this.closing = false
    this.startCueDone = false
    this.lostAnnounced = false
    this.uplinkMutedUntil = 0
    const generation = ++this.generation
    // The three calls iOS requires inside the tap, before any await.
    const ctx = this.deps.createContext()
    void ctx.resume().catch(() => undefined)
    const microphone = this.deps.requestMicrophone()
    this.ctx = ctx
    this.runStartedAt = voiceNow()
    this.stopContextTrace = traceContextState(ctx, "voice")
    voiceLog.info("session_start", { kind: "browser", mode: this.options.mode, barge_in: this.options.bargeIn, session: this.session, new_chat: this.session === null, ...contextFields(ctx) })
    this.wakeLock = new ScreenWakeLock(this.deps.wakeLock, this.deps.doc)
    this.wakeLock.acquire()
    this.keepAlive = this.deps.createKeepAlive?.() ?? null
    this.keepAlive?.play()
    this.stopNetwork = watchNetwork(this.deps.network, { offline: () => this.networkLost(), online: () => this.networkBack(), change: () => this.networkChanged() })
    if (this.session !== null) {
      this.openSocket(this.session)
      return this.attachMicrophone(microphone, generation)
    }
    return this.createThenAttach(microphone, generation)
  }

  /** A new chat: the session is created once, now that the microphone request is in flight, and the socket opens on it. */
  private async createThenAttach(microphone: Promise<MediaStream>, generation: number): Promise<void> {
    const starter = this.options.sessionId as VoiceSessionStarter
    let id: string
    try {
      id = await starter.create()
    } catch (error) {
      this.releaseMicrophone(microphone)
      if (generation === this.generation) this.failStart(error instanceof Error && error.message ? error.message : "Couldn't start a chat for voice mode.")
      return
    }
    if (generation !== this.generation || !this.ctx) {
      this.releaseMicrophone(microphone)
      starter.discard(id)
      return
    }
    this.session = id
    starter.bind(id, this)
    this.openSocket(id)
    return this.attachMicrophone(microphone, generation)
  }

  stop(): void {
    if (this.store.snapshot.status === "off" && !this.ctx) return
    voiceLog.info("session_stop", { kind: "browser", status: this.store.snapshot.status, run_ms: this.runMs() })
    this.closing = true
    dropHandoff(this)
    const saidBye = this.socket?.send({ type: "bye" }) === true
    this.socket?.close(1000, "bye")
    this.endKeptConversation(saidBye)
    this.teardown()
    this.apply({ type: "stopped" })
  }

  /** A stop from a pause, or from a resume that had not connected yet: the conversation the gateway kept for it ends too. */
  private endKeptConversation(saidBye: boolean): void {
    const session = this.session
    if (session === null) return
    if (this.pausedAt !== null) {
      // No socket to say goodbye on: end it, unless another tab or device has picked it up meanwhile.
      this.deps.endSuspended?.(session)
    } else if ((this.resumingFrom !== null || this.reconnector.active) && !saidBye) {
      // A resume or a reconnect attempt cut off while still connecting: the gateway may already have handed it the conversation, and keeps it
      // again once the cut reaches it. The goodbye follows after that, or it would find a socket attached and do nothing.
      setTimeout(() => this.deps.endSuspended?.(session), RESUME_CUT_GRACE_MS)
    }
  }

  dispose(): void {
    this.stop()
  }

  pttDown(): void {
    if (this.options.mode !== "push-to-talk" || this.store.snapshot.status !== "on" || this.talking) return
    this.talking = true
    this.pttAt = voiceNow()
    this.socket?.send({ type: "ptt_down" })
    this.syncCue()
  }

  pttUp(): void {
    if (!this.talking) return
    this.talking = false
    voiceLog.info("ptt_held", { held_ms: voiceNow() - this.pttAt })
    this.socket?.send({ type: "ptt_up" })
    this.syncCue()
  }

  dismissNotice(): void {
    this.apply({ type: "dismiss-notice" })
  }

  decisionReply(decisionId: string, reply: "yes" | "no" | "cancel"): void {
    this.socket?.send({ type: "decision_reply", decisionId, reply })
  }

  clearBackground(): void {
    this.apply({ type: "background-cleared" })
  }

  resumeFromTap(): Promise<void> {
    voiceLog.info("resume_from_tap", { status: this.store.snapshot.status, socket_open: this.socket?.isOpen === true, mic_live: this.microphoneLive(), ctx_state: this.ctx?.state })
    if (this.reconnector.active) {
      // Already getting the connection back by itself: a tap only makes it try now.
      this.reconnector.skipWait()
      return Promise.resolve()
    }
    const ctx = this.ctx
    if (!ctx || this.session === null) return this.start()
    void ctx.resume().catch(() => undefined)
    const microphone = this.microphoneLive() ? null : this.deps.requestMicrophone()
    this.watcher?.clear()
    this.endPause()
    this.reattach()
    return microphone ? this.replaceMicrophone(microphone, this.generation) : Promise.resolve()
  }

  /** The tap's connection: the open socket carries on with a `resume`, a closed one is replaced. */
  private reattach(): void {
    if (this.socket?.isOpen) {
      this.apply({ type: "resumed" })
      this.sendResume()
    } else {
      // A new attachment: it is `ready` again before audio goes up, and the `resume` follows then.
      this.apply({ type: "connecting", mode: this.options.mode })
      this.openSocket(this.session as string)
    }
  }

  // ── user pause ────────────────────────────────────────────────────────────

  /**
   * The user paused voice mode (a headset's play/pause button): speech stops at once, nothing is listened for and the
   * gateway is let go of, so it holds what finishes meanwhile. The microphone and audio stay as they are, so carrying
   * on needs no tap.
   */
  pause(): void {
    const status = this.store.snapshot.status
    // A press while the socket of a resume is still connecting pauses again: the pause carries on from when it began.
    const resuming = status === "connecting" && this.resumingFrom !== null
    if (status !== "on" && !resuming) return
    this.talking = false
    this.pausedAt = resuming ? this.resumingFrom : this.deps.now()
    this.resumingFrom = null
    this.player?.flush()
    // Frames and audio of the socket being let go of are not heard from again, and its late close is not a lost connection.
    this.socketSeq++
    this.socket?.close(USER_PAUSE_CLOSE, "paused")
    this.socket = null
    this.mediaSession?.setPlaying(false)
    this.keepAlive?.pause()
    // A pause does not keep the screen awake, and does not hold the microphone for ever.
    this.wakeLock?.release()
    this.pauseTimer = setTimeout(() => this.pauseRanOut(), PAUSE_HOLD_MS)
    this.apply({ type: "user-paused" })
  }

  /**
   * The pause action from a headset or the lock screen. Where voice mode is not running to pause (first connecting,
   * suspended by the device, paused by a call) it ends it, as the action always did; while already paused it does
   * nothing, and while a resume from a pause is still connecting it pauses again.
   */
  private mediaPause(): void {
    const status = this.store.snapshot.status
    if (status === "on" || (status === "connecting" && this.resumingFrom !== null)) this.pause()
    else if (status !== "user-paused" && status !== "off") this.stop()
  }

  /** The pause has gone on as long as the gateway keeps the attachment: the microphone is let go, and carrying on takes one tap. */
  private pauseRanOut(): void {
    this.pauseTimer = null
    if (this.store.snapshot.status !== "user-paused") return
    this.capture?.stop()
    this.capture = null
    this.apply({ type: "needs-tap" })
  }

  private clearPauseTimer(): void {
    if (this.pauseTimer === null) return
    clearTimeout(this.pauseTimer)
    this.pauseTimer = null
  }

  /**
   * The play action while paused: carry on where it left off. A browser may not hand audio or the microphone back
   * outside a tap; then the control asks for one tap instead.
   */
  resumePaused(): void {
    if (this.store.snapshot.status !== "user-paused") return
    const ctx = this.ctx
    if (!ctx || ctx.state !== "running" || !this.microphoneLive()) {
      this.apply({ type: "needs-tap" })
      return
    }
    void this.resumeFromTap()
  }

  /** Forgets a pause that is ending: the gateway is told how long it lasted once the new socket is ready. */
  private endPause(): void {
    if (this.pausedAt === null) return
    this.pendingResumeMs = Math.max(0, this.deps.now() - this.pausedAt)
    this.resumingFrom = this.pausedAt
    this.pausedAt = null
    this.clearPauseTimer()
    this.mediaSession?.setPlaying(true)
    this.keepAlive?.play()
    this.wakeLock?.acquire()
  }

  // ── socket ────────────────────────────────────────────────────────────────

  private openSocket(sessionId: string, resume = false): void {
    const seq = ++this.socketSeq
    const current = () => seq === this.socketSeq
    this.socket = this.deps.openSocket(sessionId, {
      onFrame: (frame) => { if (current()) this.onFrame(frame) },
      onAudio: (chunk) => { if (current()) this.onAudio(chunk) },
      onClose: (close) => { if (current()) this.onClose(close) },
    }, this.options.mode, resume)
  }

  private onFrame(frame: VoiceServerFrame): void {
    this.store.dispatch({ type: "frame", frame, now: this.deps.now() })
    this.applyToAudio(frame)
    this.syncCue()
  }

  /** Every state change goes through here, so the cue is re-decided from the state it leaves. */
  private apply(action: VoiceAction): void {
    this.store.dispatch(action)
    this.syncCue()
  }

  /**
   * Plays the cue the gateway's state calls for, or none. The cue never plays while speech is audible (the player
   * has an open segment, which starts at `segment_start`, before its first audio) or while the user is heard.
   */
  private syncCue(): void {
    const state = this.store.snapshot
    const settings = state.ready?.cues ?? DEFAULT_CUE_SETTINGS
    const cue = wantedCue(this.cueInputs(state, settings))
    if (!cue && !this.cuePlayer) return
    this.cuePlayer ??= this.ctx ? this.deps.createCuePlayer(this.ctx) : null
    this.cuePlayer?.set(cue, settings.volume)
  }

  private cueInputs(state: VoiceUiState, settings: VoiceCueSettings): CueInputs {
    return {
      settings,
      running: state.status === "on",
      turn: state.turn,
      hearing: state.vadSpeaking || state.partial !== "" || this.talking,
      speechAudible: this.player?.isActive() === true,
      toolBackgrounded: state.toolBackgrounded,
    }
  }

  private applyToAudio(frame: VoiceServerFrame): void {
    switch (frame.type) {
      case "ready": this.onReady(frame); break
      case "segment_start": this.traceSegmentStart(frame); this.player?.beginSegment(frame.segmentId); break
      case "segment_end": this.traceSegmentEnd(frame.segmentId); this.player?.endSegment(frame.segmentId); break
      case "stop_playback": this.onStopPlayback(frame.reason); break
      case "detached": this.onDetached(); break
      default: break
    }
  }

  /** The gateway ended this attachment: release the microphone and audio now, keeping its reason on screen. */
  private onDetached(): void {
    voiceLog.info("session_detached", { run_ms: this.runMs() })
    this.closing = true
    this.socket?.close(1000, "detached")
    this.teardown()
  }

  private onReady(frame: Extract<VoiceServerFrame, { type: "ready" }>): void {
    this.detector = this.options.bargeIn ? new OnsetDetector(frame.onset) : null
    this.resumingFrom = null
    this.onset = frame.onset
    this.pingSupported = frame.ping === true
    this.lostAnnounced = false
    this.logReady(frame)
    this.mediaSession ??= installMediaSession(
      this.deps.mediaSession,
      { onStop: () => this.stop(), onPause: () => this.mediaPause(), onPlay: () => this.resumePaused() },
      this.deps.createMediaMetadata ?? (() => null),
    )
    if (this.reconnector.active) {
      this.reconnected()
    } else {
      this.sendResume()
      this.playStartCue()
    }
  }

  /**
   * Three quick high beeps, once per start, when voice mode is live and listening: the gateway has said `ready`
   * and the microphone is capturing. Whichever of the two comes second plays it, so a start that fails (no
   * microphone, no `ready`) makes no sound. The beeps go through the cue player, never the speech player, and the
   * microphone is held back while they sound, so they cannot be heard as speech or as barge-in.
   */
  private playStartCue(): void {
    const state = this.store.snapshot
    const ctx = this.ctx
    if (this.startCueDone || this.closing || !ctx || !this.capture || state.status !== "on" || !state.ready) return
    this.startCueDone = true
    const settings = state.ready.cues
    if (!settings.enabled || settings.volume <= 0) return
    this.cuePlayer ??= this.deps.createCuePlayer(ctx)
    const from = this.deps.now()
    this.uplinkMutedUntil = from + this.cuePlayer.playStart(settings.volume) + START_CUE_TAIL_MS
  }

  private sendResume(): void {
    if (this.pendingResumeMs === null || this.store.snapshot.status !== "on" || !this.socket?.isOpen) return
    this.socket.send({ type: "resume", suspendedMs: this.pendingResumeMs })
    this.pendingResumeMs = null
  }

  private onAudio(chunk: VoiceAudioChunk): void {
    this.traceAudio(chunk)
    this.player?.enqueue(chunk.segmentId, chunk.pcm)
  }

  private onClose(close: VoiceSocketClose): void {
    this.socket = null
    voiceLog.info("session_socket_closed", { code: close.code, reason: close.reason, requested: this.closing, status: this.store.snapshot.status, run_ms: this.runMs(), open_segments: this.traces.size })
    if (this.closing) return
    if (this.reconnector.active) {
      this.attemptClosed(close)
      return
    }
    // Only an established socket can be suspended. One that never reached `ready` (a failed reconnect) failed on its own.
    const suspended = this.store.snapshot.status !== "connecting" && (this.watcher?.socketClosed() ?? false)
    if (!suspended && this.wasRunning(close)) {
      this.beginReconnect(`close_${close.code}`, this.deps.now())
      return
    }
    this.apply({ type: "closed", code: close.code, reason: close.reason, requested: false })
    if (!suspended && this.store.snapshot.status === "off") this.teardown()
  }

  // ── reconnecting ──────────────────────────────────────────────────────────

  /**
   * A running connection closed in a way that is a lost connection, not an ending. `on` is what makes it running: a pause,
   * a hang-up, a take-over or a device suspension each leave another status (or a socket nobody listens to) behind.
   */
  private wasRunning(close: VoiceSocketClose): boolean {
    return this.store.snapshot.status === "on" && isLostClose(close.code)
  }

  /**
   * The connection is lost (it closed, its watchdog or ping gave up, or the device lost its network): one `lost` chime,
   * "Reconnecting…" on screen, nothing playing and nothing going up, the microphone left running, and the attempts begin.
   * `lostAt` is when the loss was noticed (for a return from suspension, when the suspension began), for the `resume`
   * frame. After the watchdog or a ping that is later than the gateway last heard from the client; the gateway only logs it.
   */
  private beginReconnect(cause: string, lostAt: number): void {
    const state = this.store.snapshot
    const unsent = state.vadSpeaking || state.partial !== "" || this.talking
    voiceLog.warn("reconnect_start", { cause, unsent, run_ms: this.runMs() })
    this.talking = false
    this.player?.flush()
    this.finishTraces("cut", "reconnecting", null)
    this.letGoOfSocket()
    this.apply({ type: "reconnecting", unsent })
    if (!this.lostAnnounced) this.playAlert("lost")
    this.lostAnnounced = true
    this.reconnector.start(lostAt)
  }

  /** Lets go of the socket for good: its frames and its close are not heard from again. The gateway keeps what was unheard. */
  private letGoOfSocket(): void {
    this.socketSeq++
    this.socket?.close(VOICE_RECONNECTING_CLOSE, "reconnecting")
    this.socket = null
  }

  /** An attempt's socket closed. A lost connection fails the attempt; anything else is an ending, with its reason, as on any connection. */
  private attemptClosed(close: VoiceSocketClose): void {
    if (isLostClose(close.code)) {
      this.reconnector.attemptFailed()
      return
    }
    this.apply({ type: "closed", code: close.code, reason: close.reason, requested: false })
    if (this.store.snapshot.status === "off") this.teardown()
  }

  /** An attempt got `ready`: the `reconnected` chime, the microphone held back while it sounds, and the gateway told how long it was gone. */
  private reconnected(): void {
    const lostAt = this.reconnector.succeeded()
    this.pendingResumeMs = Math.max(0, this.deps.now() - lostAt)
    voiceLog.info("reconnected", { gap_ms: this.pendingResumeMs, run_ms: this.runMs() })
    this.uplinkMutedUntil = this.deps.now() + this.playAlert("reconnected") + START_CUE_TAIL_MS
    this.sendResume()
  }

  /** The alerts about the connection play through the cue player, whatever the cue settings say. Returns how long it sounds. */
  private playAlert(alert: VoiceAlert): number {
    const ctx = this.ctx
    if (!ctx || this.closing) return 0
    this.cuePlayer ??= this.deps.createCuePlayer(ctx)
    const volume = (this.store.snapshot.ready?.cues ?? DEFAULT_CUE_SETTINGS).volume
    const ms = this.cuePlayer.playAlert(alert, volume)
    voiceLog.info("alert_played", { alert, volume, ms, run_ms: this.runMs() })
    return ms
  }

  /** Nothing worked for as long as the client is willing to try: say so, with a sound, and end voice mode. */
  private giveUp(): void {
    const chimeMs = this.playAlert("gave_up")
    this.closing = true
    dropHandoff(this)
    this.socket?.close(1000, "gave up")
    // The chime is heard before the audio context closes, not before the screen changes.
    this.teardown(chimeMs + ALERT_TAIL_MS)
    this.apply({ type: "failed", message: GAVE_UP_MESSAGE })
  }

  private networkLost(): void {
    if (this.closing || this.store.snapshot.status !== "on") return
    this.beginReconnect("offline", this.deps.now())
  }

  private networkBack(): void {
    if (this.reconnector.active) this.reconnector.skipWait()
    else this.pingSocket("online")
  }

  private networkChanged(): void {
    this.pingSocket("change")
  }

  /** A network change with the socket still looking open: ask the gateway if it is there. */
  private pingSocket(cause: string): void {
    if (this.closing || this.store.snapshot.status !== "on" || !this.pingSupported || !this.socket?.isOpen) return
    voiceLog.info("ping_out", { cause })
    this.socket.ping(++this.pingId)
  }

  // ── microphone ────────────────────────────────────────────────────────────

  /** A microphone request nobody will use: the stream, once granted, is stopped. */
  private releaseMicrophone(microphone: Promise<MediaStream>): void {
    void microphone.then(stopTracks, () => undefined)
  }

  private async attachMicrophone(microphone: Promise<MediaStream>, generation: number): Promise<void> {
    try {
      const stream = await microphone
      await this.beginCapture(stream, generation)
    } catch (error) {
      // A run that was stopped (or replaced by a new start) has nobody left to tell.
      if (generation === this.generation) this.failStart(microphoneMessage(error))
    }
  }

  private async replaceMicrophone(microphone: Promise<MediaStream>, generation: number): Promise<void> {
    try {
      this.capture?.stop()
      const stream = await microphone
      await this.beginCapture(stream, generation)
    } catch (error) {
      if (generation === this.generation) this.failStart(microphoneMessage(error))
    }
  }

  /**
   * Every await that can outlive the run re-checks the generation: a stop or a
   * newer start while the prompt or the worklet was pending must leave no live track.
   */
  private async beginCapture(stream: MediaStream, generation: number): Promise<void> {
    const ctx = this.ctx
    if (generation !== this.generation || !ctx) { stopTracks(stream); return }
    this.player ??= this.deps.createPlayer(ctx, (segmentId) => {
      this.traceSegmentFinished(segmentId, "played")
      this.socket?.send({ type: "played", segmentId })
      this.syncCue()
    })
    let handle: VoiceCaptureHandle
    try {
      handle = await this.deps.startCapture(ctx, stream, (pcm) => this.onCaptureFrame(pcm))
    } catch (error) {
      stopTracks(stream)
      throw error
    }
    if (generation !== this.generation) { handle.stop(); stopTracks(stream); return }
    // A return and a tap can both have asked for a microphone: the later one wins, the earlier is let go.
    this.capture?.stop()
    this.capture = handle
    voiceLog.info("capture_attached", { track_state: handle.track?.readyState, track_muted: handle.track?.muted, ...contextFields(ctx) })
    this.watchForSuspension(ctx)
    this.playStartCue()
  }

  private watchForSuspension(ctx: VoiceAudioContext): void {
    this.watcher?.stop()
    const watcher = new SuspendWatcher(this.deps.doc, {
      // A device suspension during a pause the user asked for changes nothing visible: the pause already stands.
      onSuspended: () => { if (this.pausedAt === null) this.suspendedByDevice() },
      onReturn: ({ suspendedMs }) => { void this.handleReturn(suspendedMs) },
    }, this.deps.now)
    const track = this.capture?.track
    if (track) watcher.watchTrack(track)
    watcher.watchContext(ctx)
    this.watcher = watcher
  }

  private onCaptureFrame(pcm: Int16Array): void {
    const state = this.store.snapshot
    if (state.status !== "on" || this.deps.now() < this.uplinkMutedUntil) return
    const player = this.player
    if (this.detector && player) {
      const active = player.isActive()
      const level = rms(pcm)
      if (active) this.traceMic(level)
      if (this.detector.feed(level, active)) this.bargeIn(player, level)
    }
    if (this.options.mode === "hands-free" || this.talking) this.socket?.sendAudio(pcm)
  }

  /** Playback stops on this thread, then the gateway is told where it stopped. */
  private bargeIn(player: VoicePlayerLike, level: number): void {
    const cut = player.flush()
    this.logBargeIn(level, cut)
    this.socket?.send({ type: "barge_in", segmentId: cut?.segmentId ?? null, playedMs: cut?.playedMs ?? 0 })
    this.syncCue()
  }

  // ── suspension ────────────────────────────────────────────────────────────

  /** A reconnect under way stops: the page's return gets the connection back (the next attempt could not even be heard). */
  private suspendedByDevice(): void {
    if (this.reconnector.active) {
      this.reconnector.cancel()
      this.letGoOfSocket()
    }
    this.apply({ type: "suspended" })
  }

  /**
   * The page is back after a suspension. Put back whatever the device took,
   * without a tap where the browser allows it: the audio context and the
   * microphone. A lost socket, or a microphone the browser will not hand
   * over without a gesture, is left for the one tap-to-resume.
   */
  private async handleReturn(suspendedMs: number): Promise<void> {
    this.pendingResumeMs = suspendedMs
    const ctx = this.ctx
    const generation = this.generation
    if (!ctx || this.closing) return
    voiceLog.info("return_from_suspend", { suspended_ms: suspendedMs, ...contextFields(ctx), socket_open: this.socket?.isOpen === true, mic_live: this.microphoneLive() })
    if (!(await this.putBackAudio(ctx, generation))) return
    this.finishReturn(ctx, suspendedMs)
  }

  /** Everything is back, or only the connection is gone (reconnect, no tap), or a gesture is needed. */
  private finishReturn(ctx: VoiceAudioContext, suspendedMs: number): void {
    if (!this.recovered(ctx) && this.canReconnectOnReturn(ctx)) {
      // Microphone and audio are back and only the connection is gone: get it back as on any loss, with no tap.
      this.watcher?.clear()
      this.beginReconnect("return_from_suspend", this.deps.now() - suspendedMs)
      return
    }
    if (!this.recovered(ctx)) {
      voiceLog.warn("return_needs_tap", { ...contextFields(ctx), socket_open: this.socket?.isOpen === true, mic_live: this.microphoneLive() })
      // A tap made meanwhile already resumed the session and is bringing the microphone back itself; only a session still paused asks for one.
      if (this.store.snapshot.status === "suspended") this.apply({ type: "needs-tap" })
      return
    }
    this.watcher?.clear()
    voiceLog.info("return_recovered", { suspended_ms: suspendedMs })
    this.apply({ type: "resumed" })
    this.sendResume()
  }

  /** Voice mode was running (it had `ready`), the page is back with a live microphone and a running context, and the socket is gone. */
  private canReconnectOnReturn(ctx: VoiceAudioContext): boolean {
    const state = this.store.snapshot
    return state.status === "suspended" && state.ready !== null && !this.socket?.isOpen && this.microphoneLive() && ctx.state === "running" && !this.reconnector.active
  }

  /** The audio context, then the microphone. False when the run ended meanwhile. */
  private async putBackAudio(ctx: VoiceAudioContext, generation: number): Promise<boolean> {
    if (ctx.state !== "running") await this.tryResumeContext(ctx)
    if (generation !== this.generation) return false
    // A lost socket is only reopened inside a tap, and that tap asks for the microphone too, so don't ask twice.
    if (this.socket?.isOpen && !this.microphoneLive()) await this.reacquireMicrophone(generation)
    return generation === this.generation
  }

  /** A microphone that died with the suspension, asked for again with no tap. A refusal or a wait leaves the tap to do it. */
  private async reacquireMicrophone(generation: number): Promise<void> {
    this.capture?.stop()
    this.capture = null
    const microphone = this.deps.requestMicrophone()
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), MICROPHONE_REACQUIRE_WAIT_MS) })
    try {
      const stream = await Promise.race([microphone, wait])
      voiceLog.info("mic_reacquire", { got_stream: Boolean(stream), waited_ms: MICROPHONE_REACQUIRE_WAIT_MS })
      if (!stream) {
        // Too slow: the tap asks again, so whatever this request yields later is let go.
        void microphone.then(stopTracks, () => undefined)
        return
      }
      await this.beginCapture(stream, generation)
    } catch (error) {
      voiceLog.warn("mic_reacquire_failed", errorFields(error))
      /* refused or failed: it needs a tap */
    } finally {
      clearTimeout(timer)
    }
  }

  /** A microphone that is neither ended nor muted by the device. */
  private microphoneLive(): boolean {
    const track = this.capture?.track
    return track?.readyState === "live" && track.muted !== true
  }

  /** Socket open, microphone live and audio running: nothing needs a gesture. */
  private recovered(ctx: VoiceAudioContext): boolean {
    return this.socket?.isOpen === true && this.microphoneLive() && ctx.state === "running"
  }

  private async tryResumeContext(ctx: VoiceAudioContext): Promise<void> {
    const wait = new Promise<void>((resolve) => setTimeout(resolve, CONTEXT_RESUME_WAIT_MS))
    const before = ctx.state
    const at = voiceNow()
    await Promise.race([ctx.resume().catch(() => undefined), wait])
    voiceLog.info("context_resume_attempt", { from: before, to: ctx.state, waited_ms: voiceNow() - at, limit_ms: CONTEXT_RESUME_WAIT_MS })
  }

  // ── teardown ──────────────────────────────────────────────────────────────

  private failStart(message: string): void {
    voiceLog.warn("session_start_failed", { message_chars: message.length, run_ms: this.runMs() })
    this.closing = true
    dropHandoff(this)
    this.socket?.close(1000, "bye")
    this.teardown()
    this.apply({ type: "failed", message })
  }

  /** `lingerMs`: keep the cue player and the audio context for that long, so a sound just started is heard out. */
  private teardown(lingerMs = 0): void {
    this.stopReconnecting()
    this.finishTraces("cut", "teardown", null)
    this.stopContextTrace?.()
    this.stopContextTrace = null
    voiceLog.info("session_teardown", { run_ms: this.runMs() })
    this.generation++
    this.talking = false
    this.pendingResumeMs = null
    this.pausedAt = null
    this.resumingFrom = null
    this.clearPauseTimer()
    this.keepAlive?.dispose()
    this.keepAlive = null
    this.capture?.stop()
    this.capture = null
    const cues = this.cuePlayer
    this.cuePlayer = null
    this.player?.dispose()
    this.player = null
    this.watcher?.stop()
    this.watcher = null
    this.detector = null
    this.mediaSession?.remove()
    this.mediaSession = null
    this.wakeLock?.release()
    this.wakeLock = null
    const ctx = this.ctx
    this.ctx = null
    this.socket = null
    releaseAudio(cues, ctx, lingerMs)
  }

  private stopReconnecting(): void {
    this.reconnector.cancel()
    this.stopNetwork?.()
    this.stopNetwork = null
  }
  // ── diagnostics ───────────────────────────────────────────────────────────

  private runMs(): number {
    return this.runStartedAt === 0 ? 0 : Math.round(voiceNow() - this.runStartedAt)
  }

  private logReady(frame: Extract<VoiceServerFrame, { type: "ready" }>): void {
    voiceLog.info("session_ready", {
      run_ms: this.runMs(),
      output_rate: frame.output?.sampleRate,
      input_rate: frame.input?.sampleRate,
      player_rate: VOICE_OUTPUT_SAMPLE_RATE,
      capture_rate: VOICE_INPUT_SAMPLE_RATE,
      barge_in: this.detector !== null,
      ...contextFields(this.ctx),
    })
    // The player and the capture worklet use the fixed protocol rates, not what the gateway advertised.
    if (frame.output?.sampleRate !== VOICE_OUTPUT_SAMPLE_RATE) {
      voiceLog.warn("output_rate_mismatch", { advertised: frame.output?.sampleRate, used: VOICE_OUTPUT_SAMPLE_RATE })
    }
    if (frame.input?.sampleRate !== VOICE_INPUT_SAMPLE_RATE) {
      voiceLog.warn("input_rate_mismatch", { advertised: frame.input?.sampleRate, used: VOICE_INPUT_SAMPLE_RATE })
    }
  }

  private traceSegmentStart(frame: Extract<VoiceServerFrame, { type: "segment_start" }>): void {
    if (this.traces.has(frame.segmentId)) voiceLog.warn("segment_restart", { segment: frame.segmentId })
    this.traces.set(frame.segmentId, new SegmentTrace(frame.segmentId, voiceNow(), frame.text?.length ?? 0))
  }

  private traceSegmentEnd(segmentId: number): void {
    const trace = this.traces.get(segmentId)
    if (!trace) {
      voiceLog.warn("segment_end_unknown", { segment: segmentId })
      return
    }
    trace.end(voiceNow())
    if (trace.frames === 0) voiceLog.warn("segment_end_without_audio", { segment: segmentId, since_start_ms: voiceNow() - trace.startedAtMs })
  }

  private traceAudio(chunk: VoiceAudioChunk): void {
    const now = voiceNow()
    const trace = this.traces.get(chunk.segmentId)
    const step = this.audioSeq.next(chunk.seq)
    if (!trace) {
      const fields = { segment: chunk.segmentId, seq: chunk.seq, samples: chunk.pcm.length }
      const cutAt = this.cutAt.get(chunk.segmentId)
      if (cutAt !== undefined) {
        voiceLog.debug("audio_after_cut", () => ({ ...fields, since_cut_ms: Math.round(now - cutAt) }))
      } else {
        voiceLog.warn("audio_without_segment", fields)
      }
      return
    }
    if (trace.ended) voiceLog.warn("audio_after_segment_end", { segment: chunk.segmentId, seq: chunk.seq, late_ms: now - (trace.endedAtMs ?? now) })
    if (trace.frames === 0) {
      voiceLog.info("segment_first_audio", { segment: chunk.segmentId, since_start_ms: now - trace.startedAtMs, seq: chunk.seq, samples: chunk.pcm.length })
    }
    trace.frame(step, VOICE_AUDIO_HEADER_BYTES + chunk.pcm.length * 2, chunk.pcm.length, now)
  }

  /** Microphone level while speech is audible: the figure the onset detector sees, for judging echo against the threshold. */
  private traceMic(level: number): void {
    for (const trace of this.traces.values()) trace.micLevel(level)
    const threshold = this.onset?.threshold
    if (threshold !== undefined && level >= threshold) voiceLog.debug("onset_level", { level, threshold })
  }

  private logBargeIn(level: number, cut: { segmentId: number | null; playedMs: number } | null): void {
    const threshold = this.onset?.threshold
    const minSpeechMs = this.onset?.minSpeechMs
    voiceLog.info("barge_in_local", { level, threshold, min_speech_ms: minSpeechMs, segment: cut?.segmentId ?? null, played_ms: cut?.playedMs ?? 0, mic_live: this.microphoneLive() })
    this.finishTraces("cut", "barge_in", cut?.segmentId ?? null)
  }

  private onStopPlayback(reason: string): void {
    const cut = this.player?.flush() ?? null
    voiceLog.info("playback_cut", { reason: "stop_playback", cause: reason, segment: cut?.segmentId ?? null, played_ms: cut?.playedMs ?? 0 })
    this.finishTraces("cut", `stop_playback_${reason}`, cut?.segmentId ?? null)
  }

  private traceSegmentFinished(segmentId: number, outcome: "played" | "cut", reason?: string, cutSegment?: number | null): void {
    const trace = this.traces.get(segmentId)
    if (!trace) return
    this.traces.delete(segmentId)
    voiceLog.info("segment_summary", { ...trace.summary(outcome, voiceNow(), VOICE_OUTPUT_SAMPLE_RATE), reason, cut_here: cutSegment === segmentId })
  }

  /** The player dropped everything: each segment still open ends as cut. */
  private finishTraces(outcome: "played" | "cut", reason: string, cutSegment: number | null): void {
    if (outcome === "cut") this.rememberCut([...this.traces.keys()])
    for (const id of [...this.traces.keys()]) this.traceSegmentFinished(id, outcome, reason, cutSegment)
  }

  /** The segments just cut, so the audio still in flight for them is logged at debug, as the player does. */
  private rememberCut(ids: number[]): void {
    const now = voiceNow()
    for (const [id, at] of this.cutAt) if (now - at >= CUT_MEMORY_MS) this.cutAt.delete(id)
    for (const id of ids) this.cutAt.set(id, now)
  }
}
