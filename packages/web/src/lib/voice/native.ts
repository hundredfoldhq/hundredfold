import type { VoiceMode } from "@hundredfold/gateway-events"
import type { HundredfoldNativeBridge, NativeStateEvent } from "@/platform/native-bridge"
import { errorFields, voiceLog, voiceNow } from "@/lib/voice-log"
import { parseServerFrame } from "./socket"
import { describeServerFrame, isChattyFrame } from "./trace"
import { VoiceStore, dropHandoff, type VoiceController, type VoiceSessionStarter } from "./controller"
import type { VoiceUiState } from "./state"

export interface NativeVoiceOptions {
  /** The chat, or how to create one when the control is on a new chat. */
  sessionId: string | VoiceSessionStarter
  mode: VoiceMode
  origin: string
}

/** The native voice commands, when the shell offers them. */
export type NativeVoiceBridge = HundredfoldNativeBridge & Required<Pick<HundredfoldNativeBridge, "voiceStart" | "voiceStop" | "voicePtt">>

export function nativeVoiceBridge(bridge: HundredfoldNativeBridge | undefined): NativeVoiceBridge | null {
  if (!bridge || !bridge.voiceStart || !bridge.voiceStop || !bridge.voicePtt) return null
  return bridge as NativeVoiceBridge
}

/** Only these are worth a specific sentence; every other code (unsupported, voice-busy, ...) is the generic one. */
const START_ERRORS: Record<string, string> = {
  "permission-denied": "Microphone permission was denied. Allow it in the phone's settings for this app.",
  "not-paired": "This app is not paired with the gateway.",
  // The phone's audio calls of an earlier run never came back: nothing but restarting the app clears that.
  "voice-audio-stuck": "Voice audio stopped responding. Close and reopen the app to use voice mode again.",
}
const GENERIC_START_ERROR = "Couldn't start voice mode on this device."

/** The shell's native errors are kebab-case (`permission-denied`); an underscored spelling means the same. */
function kebab(code: string): string {
  return code.trim().toLowerCase().replaceAll("_", "-")
}

function errorCode(error: unknown): string {
  if (typeof error === "string") return kebab(error)
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code
    if (typeof code === "string") return kebab(code)
    const message = (error as { message?: unknown }).message
    if (typeof message === "string") return kebab(message)
  }
  return ""
}

export function nativeStartMessage(error: unknown): string {
  const code = errorCode(error)
  return Object.hasOwn(START_ERRORS, code) ? START_ERRORS[code] : GENERIC_START_ERROR
}

/**
 * Shell stops that have been asked for, per bridge. The shell ends a voice run in
 * the background (it says goodbye, closes the socket and gives the audio session
 * back), and refuses a start with `voice-busy` until that is done. The screen is
 * ready for another tap the moment a stop is requested, so a start must wait for the
 * stop before it.
 */
interface ShellStops {
  /** The stop in flight, until the shell has answered it. */
  pending: Promise<void> | null
  /** When the last stop was requested; a `voice-busy` soon after one is teardown still running. */
  lastAt: number
}
const shellStops = new WeakMap<NativeVoiceBridge, ShellStops>()

/** A `voice-busy` within this long of a stop is that stop still finishing, not another run. */
const RECENT_STOP_MS = 10_000
/** How long a start waits for the shell to finish ending the run before it. */
const TEARDOWN_WAIT_MS = 6_000
const TEARDOWN_POLL_MS = 100

/** `promise`, or a timeout (whichever is first): a stop the shell never answers must not hold the next start back for ever. */
function boundedWait(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    void promise.finally(() => { clearTimeout(timer); resolve() })
  })
}

function stopsOf(bridge: NativeVoiceBridge): ShellStops {
  let stops = shellStops.get(bridge)
  if (!stops) shellStops.set(bridge, (stops = { pending: null, lastAt: 0 }))
  return stops
}

let tokenSeq = 0
/** A token for one start, unique among this page's starts: the shell matches a stop to the start it means by it. */
function mintStartToken(): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ?? `t${Date.now().toString(36)}-${(tokenSeq += 1).toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const NATIVE_STATES = new Set(["connecting", "running", "paused", "stopped"])

/** The shell's own state object, whether forwarded parsed or as a string. */
export function asNativeState(raw: unknown): NativeStateEvent | null {
  let value = raw
  if (typeof raw === "string") {
    try { value = JSON.parse(raw) } catch { return null }
  }
  if (!value || typeof value !== "object") return null
  const event = value as { type?: unknown; state?: unknown; code?: unknown }
  if (event.type !== "native_state" || typeof event.state !== "string" || !NATIVE_STATES.has(event.state)) return null
  // `code` is only meaningful as a number; anything else is dropped rather than trusted.
  return typeof event.code === "number" ? (value as NativeStateEvent) : ({ ...(value as NativeStateEvent), code: undefined })
}

/**
 * Voice mode in the mobile shell: the shell opens the voice socket and owns
 * the microphone and speaker, so this side only starts and stops it and
 * renders the gateway's frames, which are forwarded unchanged. That keeps it
 * running with the screen locked, when a WebView's JavaScript may not be.
 */
export class NativeVoiceSession implements VoiceController {
  private readonly store = new VoiceStore()
  private stopping = false
  /** Counts starts, so a start still waiting or retrying when the person stopped and started again gives up. */
  private run = 0
  /** The current run's start token, sent with its start and with every stop meant for it. */
  private token = ""
  /**
   * Starts that are still waiting for the shell's answer, by token, and whether a stop was asked for since. A start
   * answered after its stop needs the stop again, even when a newer start has begun since: the run it brought up
   * carries its own token, and a stop for the newer start would not end it.
   */
  private readonly starting = new Map<string, boolean>()
  private talking = false
  // Diagnostics only.
  private startedAt = 0
  private forwarded = 0
  private lastForwardedAt = 0
  private pttAt = 0

  private session: string | null

  constructor(
    private readonly bridge: NativeVoiceBridge,
    private readonly options: NativeVoiceOptions,
    private readonly now: () => number = Date.now,
  ) {
    this.session = typeof options.sessionId === "string" ? options.sessionId : null
    // Only where the shell has the command: without it the panel shows the words to say, not buttons that do nothing.
    const send = bridge.voiceDecisionReply?.bind(bridge)
    if (send) this.decisionReply = (decisionId, reply) => { void send({ decisionId, reply }).catch(() => undefined) }
  }

  /** A tap on the decision confirmation, as the native shell sends it. Absent when the shell cannot. */
  readonly decisionReply?: VoiceController["decisionReply"]

  boundSessionId = (): string | null => this.session

  getSnapshot = (): VoiceUiState => this.store.snapshot
  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  start(): Promise<void> {
    if (this.store.snapshot.status !== "off") return Promise.resolve()
    this.stopping = false
    this.run += 1
    this.token = mintStartToken()
    this.talking = false
    this.startedAt = voiceNow()
    voiceLog.info("session_start", { kind: "native", mode: this.options.mode, session: this.session, new_chat: this.session === null })
    this.store.dispatch({ type: "connecting", mode: this.options.mode })
    if (this.session === null) return this.createThenStart(this.run)
    return this.startShell(this.session, this.run)
  }

  /** A new chat: the shell needs the id, so the session is created first and the shell started on it. */
  private async createThenStart(run: number): Promise<void> {
    const starter = this.options.sessionId as VoiceSessionStarter
    const startedAt = this.startedAt
    let id: string
    try {
      id = await starter.create()
    } catch (error) {
      if (!this.settles(run, startedAt, "create", error)) return
      this.store.dispatch({ type: "failed", message: error instanceof Error && error.message ? error.message : GENERIC_START_ERROR })
      return
    }
    // Stopped meanwhile, or stopped and started again (the later start makes its own chat).
    if (this.stopping || run !== this.run || this.store.snapshot.status === "off") {
      starter.discard(id)
      return
    }
    this.session = id
    starter.bind(id, this)
    return this.startShell(id, run)
  }

  private startShell(sessionId: string, run: number): Promise<void> {
    // The shell command is invoked inside the tap when the chat exists; its result is awaited afterwards.
    // The one exception is a stop still in flight: the start follows it rather than racing it.
    // This run's own start time: a newer start resets `startedAt`, and a stale answer is logged against its own run.
    const startedAt = this.startedAt
    // Read now, with `run`: a later start mints its own, and this run's stop must carry this run's.
    const token = this.token
    this.starting.set(token, false)
    const pending = stopsOf(this.bridge).pending
    const started = pending
      ? boundedWait(pending, TEARDOWN_WAIT_MS).then(() => this.invokeStart(sessionId, "after_stop", run, token))
      : this.invokeStart(sessionId, "now", run, token)
    return started.then(
      (result) => {
        const stopped = this.starting.get(token) === true
        this.starting.delete(token)
        if (!result) return
        voiceLog.info("native_voice_started", { ok: result.ok, wait_ms: voiceNow() - startedAt })
        if (!result.ok) {
          if (this.settles(run, startedAt, "shell", "unsupported")) this.store.dispatch({ type: "failed", message: nativeStartMessage("unsupported") })
        }
        // The stop that came while the shell was still starting reached a shell with nothing of ours
        // running yet (or only the run before it). The run has come up since, so end it now.
        else if (stopped) {
          voiceLog.info("native_stop_after_start", { wait_ms: voiceNow() - startedAt, superseded: run !== this.run })
          this.requestShellStop(token)
        }
      },
      (error: unknown) => {
        this.starting.delete(token)
        // The shell cancels a start that was waiting for the run before it when the person stops. That is
        // not a failure to show: this session is already stopped (or is a newer start's to settle).
        if (errorCode(error) === "voice-cancelled") {
          voiceLog.info("native_voice_start_cancelled", { wait_ms: voiceNow() - startedAt })
          if (this.isCurrent(run)) {
            dropHandoff(this)
            this.store.dispatch({ type: "stopped" })
          }
          return
        }
        if (!this.settles(run, startedAt, "shell", error)) return
        voiceLog.warn("native_voice_start_failed", { code: errorCode(error), wait_ms: voiceNow() - startedAt, ...errorFields(error) })
        this.store.dispatch({ type: "failed", message: nativeStartMessage(error) })
      },
    )
  }

  /** The start is still the one on screen: not stopped since, and no newer start has begun. */
  private isCurrent(run: number): boolean {
    return run === this.run && !this.stopping
  }

  /**
   * Whether a start that ended badly still owns the screen. A stopped start (or one a newer start replaced) can
   * still fail afterwards: the shell answers a run cut short by the stop with `transport-failed`, and a chat that
   * was still being created can fail to be made. That is the end of a run already over, not an error to show.
   */
  private settles(run: number, startedAt: number, step: "create" | "shell", error: unknown): boolean {
    if (this.isCurrent(run)) return true
    voiceLog.info("native_voice_start_stale", { step, code: errorCode(error), stopped: this.stopping, superseded: run !== this.run, wait_ms: voiceNow() - startedAt })
    return false
  }

  /**
   * Ask the shell to start, once. A stop that was still running when this session
   * began has been waited for already; one the shell is still finishing anyway (a
   * lock-screen stop, an engine that is slow to release) answers `voice-busy`, so a
   * busy answer soon after a stop of ours waits for the shell to go idle and asks again.
   */
  private async invokeStart(sessionId: string, when: "now" | "after_stop", run: number, token: string): Promise<{ ok: boolean } | null> {
    // The session may have been ended while it waited (or ended and started again, which is a newer
    // start's to make); a stopped session does not start the shell.
    const abandoned = () => this.stopping || run !== this.run
    if (abandoned()) return null
    if (when === "after_stop") voiceLog.info("native_start_after_stop", { wait_ms: voiceNow() - this.startedAt })
    const ask = () => this.bridge.voiceStart(
      { target: { origin: this.options.origin }, sessionId, mode: this.options.mode, token },
      (raw) => this.onForwarded(raw),
    )
    try {
      return await ask()
    } catch (error) {
      if (abandoned() || errorCode(error) !== "voice-busy" || !(await this.shellIdleSoon(abandoned))) throw error
      voiceLog.info("native_start_retry", { wait_ms: voiceNow() - this.startedAt })
      return ask()
    }
  }

  /** After a `voice-busy` that follows a stop of ours: wait for the shell to report no run, or give up. */
  private async shellIdleSoon(abandoned: () => boolean): Promise<boolean> {
    const stops = stopsOf(this.bridge)
    if (!this.bridge.voiceStatus || Date.now() - stops.lastAt > RECENT_STOP_MS) return false
    const deadline = Date.now() + TEARDOWN_WAIT_MS
    while (!abandoned() && Date.now() < deadline) {
      const status = await this.bridge.voiceStatus().catch(() => null)
      if (status && !status.running) return !abandoned()
      await new Promise((resolve) => setTimeout(resolve, TEARDOWN_POLL_MS))
    }
    return false
  }

  stop(): void {
    if (this.store.snapshot.status === "off") return
    this.stopping = true
    this.talking = false
    voiceLog.info("session_stop", { kind: "native", status: this.store.snapshot.status, run_ms: Math.round(voiceNow() - this.startedAt), forwarded: this.forwarded })
    dropHandoff(this)
    if (this.starting.has(this.token)) this.starting.set(this.token, true)
    this.requestShellStop(this.token)
    this.store.dispatch({ type: "stopped" })
  }

  /** Stops the run that carries `token`; the shell leaves any other start or run alone. */
  private requestShellStop(token: string): void {
    if (!token) return
    const stops = stopsOf(this.bridge)
    stops.lastAt = Date.now()
    const done = this.bridge.voiceStop({ token }).then(() => undefined, () => undefined)
    const tracked = done.finally(() => { if (stops.pending === tracked) stops.pending = null })
    stops.pending = tracked
  }

  dispose(): void {
    this.stop()
  }

  pttDown(): void {
    if (this.options.mode !== "push-to-talk" || this.store.snapshot.status !== "on" || this.talking) return
    this.talking = true
    this.pttAt = voiceNow()
    void this.bridge.voicePtt({ down: true }).catch(() => undefined)
  }

  pttUp(): void {
    if (!this.talking) return
    this.talking = false
    voiceLog.info("ptt_held", { held_ms: voiceNow() - this.pttAt, kind: "native" })
    void this.bridge.voicePtt({ down: false }).catch(() => undefined)
  }

  /**
   * The shell resumes by itself after a lock or an interruption, so a tap has nothing to do then. A pause the listener
   * made (an AirPods press, the lock screen) is theirs to end: the tap tells the shell, which carries on where it stopped.
   * The state returns to running when the shell reports it, not here.
   */
  resumeFromTap(): Promise<void> {
    if (this.store.snapshot.status !== "user-paused" || !this.bridge.voiceResume) return Promise.resolve()
    voiceLog.info("native_voice_resume", { via: "tap" })
    return this.bridge.voiceResume().then(() => undefined, (error: unknown) => {
      voiceLog.warn("native_voice_resume_failed", errorFields(error))
    })
  }

  dismissNotice(): void {
    this.store.dispatch({ type: "dismiss-notice" })
  }

  clearBackground(): void {
    this.store.dispatch({ type: "background-cleared" })
  }

  private onForwarded(raw: unknown): void {
    if (this.stopping) {
      voiceLog.debug("native_frame_after_stop", { kind: typeof raw })
      return
    }
    const native = asNativeState(raw)
    const frame = native ? null : parseServerFrame(typeof raw === "string" ? raw : JSON.stringify(raw))
    this.logForwarded(raw, native, frame)
    if (native) this.store.dispatch({ type: "native-state", state: native.state, reason: native.reason, code: native.code, unsent: native.unsent === true })
    else if (frame) this.store.dispatch({ type: "frame", frame, now: this.now() })
    // A run the shell or gateway ended while the button was held leaves nothing held.
    if (this.store.snapshot.status === "off") this.talking = false
  }

  /** What the shell forwarded and what the web side made of it. The shell's audio never passes through here. */
  private logForwarded(raw: unknown, native: NativeStateEvent | null, frame: ReturnType<typeof parseServerFrame>): void {
    const at = voiceNow()
    const gap = this.lastForwardedAt === 0 ? null : at - this.lastForwardedAt
    this.lastForwardedAt = at
    this.forwarded += 1
    if (native) {
      voiceLog.info("native_state", { state: native.state, reason: native.reason, code: native.code, status: this.store.snapshot.status, gap_ms: gap })
    } else if (frame) {
      const fields = () => ({ via: "native", type: frame.type, gap_ms: gap, ...describeServerFrame(frame) })
      if (isChattyFrame(frame)) voiceLog.debug("frame_in", fields)
      else voiceLog.info("frame_in", fields)
    } else {
      voiceLog.warn("native_frame_ignored", { kind: typeof raw, chars: typeof raw === "string" ? raw.length : undefined })
    }
  }
}
