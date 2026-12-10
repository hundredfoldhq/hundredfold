import { vi } from "vitest"
import type { VoiceClientFrame, VoiceServerFrame } from "@hundredfold/gateway-events"
import { ALERT_MS, START_CUE_MS, VoiceCuePlayer, type VoiceCuePlayerLike } from "../cues"
import { floatToInt16 } from "../pcm"
import { VoicePlayer } from "../player"
import type { VoiceSessionStarter } from "../controller"
import { BrowserVoiceSession, type BrowserVoiceDeps, type VoiceAudioContext, type VoiceSocketLike } from "../session"
import type { VoiceSocketHandlers } from "../socket"
import { FakeAudioContext, pcm } from "./fakes"

export class Emitter {
  private listeners = new Map<string, Set<() => void>>()
  addEventListener(type: string, l: () => void) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(l) }
  removeEventListener(type: string, l: () => void) { this.listeners.get(type)?.delete(l) }
  emit(type: string) { for (const l of [...(this.listeners.get(type) ?? [])]) l() }
  listenerCount() { let n = 0; for (const set of this.listeners.values()) n += set.size; return n }
}

export class FakeTrack extends Emitter {
  readyState = "live"
  muted = false
  stopped = false
  stop() { this.stopped = true; this.readyState = "ended" }
}

export class FakeSessionContext extends FakeAudioContext implements VoiceAudioContext {
  private emitter = new Emitter()
  state = "running"
  resume = vi.fn(async () => { this.state = "running" })
  close = vi.fn(async () => { this.state = "closed" })
  addEventListener(type: "statechange", l: () => void) { this.emitter.addEventListener(type, l) }
  removeEventListener(type: "statechange", l: () => void) { this.emitter.removeEventListener(type, l) }
  setState(state: string) { this.state = state; this.emitter.emit("statechange") }
}

export class FakeSocket implements VoiceSocketLike {
  isOpen = true
  frames: VoiceClientFrame[] = []
  audio: Int16Array[] = []
  closed: { code?: number; reason?: string } | null = null
  constructor(readonly handlers: VoiceSocketHandlers) {}
  send(frame: VoiceClientFrame) { if (!this.isOpen) return false; this.frames.push(frame); return true }
  sendAudio(p: Int16Array) { if (!this.isOpen) return false; this.audio.push(p); return true }
  ping(id: number) { return this.send({ type: "ping", id }) }
  close(code?: number, reason?: string) { if (!this.isOpen) return; this.isOpen = false; this.closed = { code, reason }; this.handlers.onClose({ code: code ?? 1000, reason: reason ?? "" }) }
  serverFrame(frame: VoiceServerFrame) { this.handlers.onFrame(frame) }
  serverAudio(segmentId: number, samples = 480) { this.handlers.onAudio({ seq: 0, segmentId, pcm: pcm(samples) }) }
  drop(code: number) { this.isOpen = false; this.handlers.onClose({ code, reason: "" }) }
  types() { return this.frames.map((f) => f.type) }
}

export const READY: Extract<VoiceServerFrame, { type: "ready" }> = {
  type: "ready", protocol: 1, sessionId: "s",
  input: { encoding: "pcm16", sampleRate: 16000 }, output: { encoding: "pcm16", sampleRate: 24000 },
  stt: { provider: "local", partials: true }, tts: { provider: "local", voice: null },
  onset: { threshold: 0.02, minSpeechMs: 250 }, backgrounding: "native", limits: { maxUtteranceSeconds: 60 },
}

/** One 20 ms frame at an RMS level. */
export function frameAt(level: number): Int16Array {
  const out = new Int16Array(320)
  for (let i = 0; i < 320; i++) out[i] = floatToInt16(level * Math.SQRT2 * Math.sin((2 * Math.PI * 200 * i) / 16000))
  return out
}

export class FakeDocument extends Emitter {
  visibilityState = "visible"
  set(state: "visible" | "hidden") { this.visibilityState = state; this.emit("visibilitychange") }
}

export class FakeNetwork {
  readonly window = new Emitter()
  readonly connection = new Emitter()
  /** Listeners still attached, both targets. */
  listenerCount() { return this.window.listenerCount() + this.connection.listenerCount() }
}

export interface Rig {
  session: BrowserVoiceSession
  calls: string[]
  /** The session id of each socket opened. */
  opened: string[]
  sockets: FakeSocket[]
  contexts: FakeSessionContext[]
  tracks: FakeTrack[]
  doc: FakeDocument
  mediaSession: { metadata: unknown; playbackState: string; setActionHandler: ReturnType<typeof vi.fn> }
  emitCapture: (pcmFrame: Int16Array) => void
  micError: { value: unknown }
  clock: { now: number }
  captureStops: ReturnType<typeof vi.fn>
  /** What the cue player was told, in order: `thinking@0.3`, `tool@0.3`, `stop`. */
  cues: string[]
  /** Each start cue (three beeps) the cue player was asked for, as `start@<volume>`. */
  startBeeps: string[]
  /** Pending prompts and worklet loads, when the rig was built to defer them. */
  micGates: Gate<MediaStream>[]
  captureGates: Gate<void>[]
  wakeLock: { request: ReturnType<typeof vi.fn>; sentinels: Array<{ released: boolean; drop(): void }> }
  /** What the silent keep-alive element was told, in order. */
  keepAlive: string[]
  /** The sessions a goodbye for a paused conversation was sent for. */
  endedSuspended: string[]
  /** Each connection alert the cue player was asked for, as `lost@0.3`. */
  alerts: string[]
  /** For each socket opened, whether it was a reconnect attempt (`?resume=1`). */
  resumeFlags: boolean[]
  network: FakeNetwork
}

export interface Gate<T> { open(value: T extends void ? void : T): void; fail(error: unknown): void }

export function rig(options: Partial<{ mode: "hands-free" | "push-to-talk"; bargeIn: boolean; deferMic: boolean; deferCapture: boolean; startBeepsStillSounding: boolean; realCuePlayer: boolean; sessionId: string | VoiceSessionStarter }> = {}): Rig {
  const micGates: Gate<MediaStream>[] = []
  const captureGates: Gate<void>[] = []
  const calls: string[] = []
  const opened: string[] = []
  const sockets: FakeSocket[] = []
  const contexts: FakeSessionContext[] = []
  const tracks: FakeTrack[] = []
  const doc = new FakeDocument()
  const micError = { value: null as unknown }
  const clock = { now: 1_000_000 }
  const captureStops = vi.fn()
  let sink: (p: Int16Array) => void = () => {}
  const wakeLock = {
    sentinels: [] as Array<{ released: boolean; drop(): void }>,
    request: vi.fn(async (_type: "screen") => {
      const listeners: Array<() => void> = []
      const sentinel = {
        released: false,
        release: async () => { sentinel.released = true },
        addEventListener: (_t: "release", l: () => void) => { listeners.push(l) },
        drop: () => { sentinel.released = true; for (const l of listeners) l() },
      }
      wakeLock.sentinels.push(sentinel)
      return sentinel
    }),
  }
  const mediaSession = { metadata: null as unknown, playbackState: "none", setActionHandler: vi.fn() }
  const keepAlive: string[] = []
  const endedSuspended: string[] = []
  const cues: string[] = []
  const startBeeps: string[] = []
  const alerts: string[] = []
  const resumeFlags: boolean[] = []
  const network = new FakeNetwork()
  const cuePlayer: VoiceCuePlayerLike = {
    // The beeps are over a moment later unless a test is looking at the time they sound.
    playStart: (volume) => { startBeeps.push(`start@${volume}`); if (!options.startBeepsStillSounding) clock.now += 5_000; return START_CUE_MS },
    playAlert: (alert, volume) => { alerts.push(`${alert}@${volume}`); return ALERT_MS[alert] },
    set: (cue, volume) => { const call = cue ? `${cue}@${volume}` : "stop"; if (cues.at(-1) !== call && !(call === "stop" && cues.length === 0)) cues.push(call) },
    dispose: () => { if (cues.at(-1) !== "stop") cues.push("stop") },
  }
  let realPlayer: VoiceCuePlayer | null = null
  const deps: BrowserVoiceDeps = {
    openSocket: (id, handlers, _mode, resume) => { calls.push("socket"); opened.push(id); resumeFlags.push(resume === true); const s = new FakeSocket(handlers); sockets.push(s); return s },
    endSuspended: (id) => { endedSuspended.push(id) },
    createContext: () => { calls.push("context"); const c = new FakeSessionContext(); contexts.push(c); const resume = c.resume; c.resume = vi.fn(async () => { calls.push("resume"); return resume() }); return c },
    requestMicrophone: () => {
      calls.push("microphone")
      if (micError.value) return Promise.reject(micError.value)
      const track = new FakeTrack(); tracks.push(track)
      const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
      if (!options.deferMic) return Promise.resolve(stream)
      return new Promise<MediaStream>((resolve, reject) => { micGates.push({ open: () => resolve(stream), fail: reject }) })
    },
    startCapture: async (_ctx, stream, onFrame) => {
      if (options.deferCapture) await new Promise<void>((resolve, reject) => { captureGates.push({ open: resolve, fail: reject }) })
      sink = onFrame
      const track = (stream as unknown as { getAudioTracks(): FakeTrack[] }).getAudioTracks()[0]
      return { track, stop: () => { captureStops(); track.stop() } }
    },
    createPlayer: (ctx, onPlayed) => new VoicePlayer(ctx, { onPlayed }),
    createCuePlayer: (ctx) => (options.realCuePlayer ? (realPlayer ??= new VoiceCuePlayer(ctx)) : cuePlayer),
    doc,
    mediaSession,
    wakeLock,
    createMediaMetadata: () => ({ title: "Voice mode is on" }),
    createKeepAlive: () => ({ play: () => { keepAlive.push("play") }, pause: () => { keepAlive.push("pause") }, dispose: () => { keepAlive.push("dispose") } }),
    network,
    now: () => clock.now,
  }
  const session = new BrowserVoiceSession({ sessionId: options.sessionId ?? "s1", mode: options.mode ?? "hands-free", bargeIn: options.bargeIn ?? true }, deps)
  return { session, calls, opened, sockets, contexts, tracks, doc, mediaSession, emitCapture: (f) => sink(f), micError, clock, captureStops, cues, startBeeps, micGates, captureGates, wakeLock, keepAlive, endedSuspended, alerts, resumeFlags, network }
}

export async function started(options?: Parameters<typeof rig>[0]) {
  const r = rig(options)
  await r.session.start()
  r.sockets[0].serverFrame(READY)
  return r
}
