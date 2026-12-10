import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { VOICE_PING_TIMEOUT_MS, VOICE_READY_TIMEOUT_MS, VOICE_RECONNECT_BACKOFF_MS, VOICE_RECONNECT_GIVE_UP_MS } from "@hundredfold/gateway-events"
import { ALERT_MS, START_CUE_TAIL_MS } from "../cues"
import { RECONNECTING_NOTICE, RECONNECTING_UNSENT_NOTICE, UNSENT_NOTICE, voicePhase } from "../state"
import { VoiceSocket } from "../socket"
import type { BrowserVoiceDeps } from "../session"
import { GATEWAY_SOCKET_OPEN, type GatewaySocketConnection } from "@/lib/gateway-transport"
import { resetVoiceLog } from "@/lib/voice-log"
import { READY, frameAt, rig, type Rig } from "./session-rig"

const GAVE_UP_TEXT = "Voice connection lost. Couldn't reconnect."

beforeEach(() => { vi.useFakeTimers(); resetVoiceLog() })
afterEach(() => { vi.useRealTimers() })

/** Moves both the timers and the session's clock. */
async function advance(r: Rig, ms: number): Promise<void> {
  r.clock.now += ms
  await vi.advanceTimersByTimeAsync(ms)
}

async function running(options: Parameters<typeof rig>[0] = {}, ready: object = {}) {
  const r = rig(options)
  await r.session.start()
  r.sockets[0].serverFrame({ ...READY, ...ready })
  return r
}

/** The connection is lost the way a browser reports it: no close frame. */
function loseConnection(r: Rig): void {
  r.sockets[0].drop(1006)
}

const latest = (r: Rig) => r.sockets[r.sockets.length - 1]
const snapshot = (r: Rig) => r.session.getSnapshot()

describe("a lost connection comes back by itself", () => {
  it("loss, two failed attempts, then ready: one lost chime, one reconnected chime, a resume with the gap, no start cue", async () => {
    const r = await running()
    expect(r.startBeeps).toHaveLength(1)
    loseConnection(r)
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(snapshot(r)).toMatchObject({ status: "connecting", notice: RECONNECTING_NOTICE, error: null })
    expect(voicePhase(snapshot(r))).toBe("connecting")
    // The microphone and the audio context are left alone.
    expect(r.tracks[0].stopped).toBe(false)
    expect(r.captureStops).not.toHaveBeenCalled()
    expect(r.contexts[0].close).not.toHaveBeenCalled()

    // Each attempt waits its turn in the backoff, then opens with ?resume=1 on the same chat.
    await advance(r, VOICE_RECONNECT_BACKOFF_MS[0] - 1)
    expect(r.sockets).toHaveLength(1)
    await advance(r, 1)
    expect(r.sockets).toHaveLength(2)
    expect(r.resumeFlags).toEqual([false, true])
    expect(r.opened).toEqual(["s1", "s1"])
    latest(r).drop(1006)
    await advance(r, VOICE_RECONNECT_BACKOFF_MS[1] - 1)
    expect(r.sockets).toHaveLength(2)
    await advance(r, 1)
    expect(r.sockets).toHaveLength(3)
    latest(r).drop(1011)
    await advance(r, VOICE_RECONNECT_BACKOFF_MS[2])
    expect(r.sockets).toHaveLength(4)
    expect(r.resumeFlags).toEqual([false, true, true, true])
    // Retries are silent, and so is a failed attempt on screen.
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(snapshot(r)).toMatchObject({ status: "connecting", notice: RECONNECTING_NOTICE })

    await advance(r, 1_500)
    latest(r).serverFrame(READY)
    expect(r.alerts).toEqual(["lost@0.3", "reconnected@0.3"])
    expect(r.startBeeps).toHaveLength(1)
    expect(snapshot(r)).toMatchObject({ status: "on", notice: null, error: null })
    expect(voicePhase(snapshot(r))).toBe("listening")
    const resume = latest(r).frames.find((f) => f.type === "resume")
    const gap = VOICE_RECONNECT_BACKOFF_MS[0] + VOICE_RECONNECT_BACKOFF_MS[1] + VOICE_RECONNECT_BACKOFF_MS[2] + 1_500
    expect(resume).toEqual({ type: "resume", suspendedMs: gap })
    // Nothing else happens afterwards: no more attempts, no timers left.
    await advance(r, 10 * 60_000)
    expect(r.sockets).toHaveLength(4)
    expect(r.alerts).toEqual(["lost@0.3", "reconnected@0.3"])
  })

  it("the backoff repeats its last wait", async () => {
    const r = await running()
    loseConnection(r)
    const waits = [...VOICE_RECONNECT_BACKOFF_MS, VOICE_RECONNECT_BACKOFF_MS.at(-1)!]
    for (let i = 0; i < waits.length; i++) {
      await advance(r, waits[i] - 1)
      expect(r.sockets).toHaveLength(i + 1)
      await advance(r, 1)
      expect(r.sockets).toHaveLength(i + 2)
      latest(r).drop(1006)
    }
  })

  it("holds the microphone back from the gateway while the reconnected chime sounds and for the start cue's tail", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    latest(r).serverFrame(READY)
    r.emitCapture(frameAt(0.1))
    expect(latest(r).audio).toHaveLength(0)
    await advance(r, ALERT_MS.reconnected + START_CUE_TAIL_MS - 1)
    r.emitCapture(frameAt(0.1))
    expect(latest(r).audio).toHaveLength(0)
    await advance(r, 1)
    r.emitCapture(frameAt(0.1))
    expect(latest(r).audio).toHaveLength(1)
  })

  it("a reconnect within 250 ms of the loss plays both alerts whole and in order, and the microphone waits for the queued one and the start cue's tail", async () => {
    const r = await running({ realCuePlayer: true })
    const ctx = r.contexts[0]
    const alertSources = () => r.contexts[0].sources.filter((s) => (s.buffer as unknown) !== null && !s.loop).slice(1) // the first is the start cue
    loseConnection(r)
    r.clock.now += 250
    ctx.currentTime = 0.25
    await vi.advanceTimersByTimeAsync(250)
    latest(r).serverFrame(READY) // ready the moment the first retry connects
    const [lost, reconnected] = alertSources()
    expect(lost.startedAt).toBe(0)
    // `lost` lasts 390 ms: `reconnected` starts when it has ended, not at 250 ms.
    expect(reconnected.startedAt).toBe(0.39)
    expect(lost.stoppedAt).toBeNull()
    expect(snapshot(r).status).toBe("on")
    // Held until the queued chime (140 ms of wait + 360 ms) and the tail have passed.
    const holdMs = 390 - 250 + 360 + START_CUE_TAIL_MS
    r.emitCapture(frameAt(0.1))
    await advance(r, holdMs - 1)
    r.emitCapture(frameAt(0.1))
    expect(latest(r).audio).toHaveLength(0)
    await advance(r, 1)
    r.emitCapture(frameAt(0.1))
    expect(latest(r).audio).toHaveLength(1)
  })

  it("sends no microphone audio while reconnecting, and keeps capturing", async () => {
    const r = await running()
    loseConnection(r)
    r.emitCapture(frameAt(0.1))
    await advance(r, 250)
    r.emitCapture(frameAt(0.1))
    expect(r.sockets.flatMap((s) => s.audio)).toHaveLength(0)
    expect(r.captureStops).not.toHaveBeenCalled()
  })

  it("drops what was playing when the connection is lost", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "segment_start", segmentId: 1, messageId: null, text: "Long reply." })
    r.sockets[0].serverAudio(1, 12_000)
    const player = (r.session as unknown as { player: { isActive(): boolean } }).player
    expect(player.isActive()).toBe(true)
    loseConnection(r)
    expect(player.isActive()).toBe(false)
  })

  it("a second loss after a reconnect is a second outage: its own lost and reconnected chimes", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    latest(r).serverFrame(READY)
    latest(r).drop(1006)
    await advance(r, 250)
    latest(r).serverFrame(READY)
    expect(r.alerts).toEqual(["lost@0.3", "reconnected@0.3", "lost@0.3", "reconnected@0.3"])
    expect(r.startBeeps).toHaveLength(1)
  })

  it("plays the alerts with the volume of the gateway's cue settings, even with cues off", async () => {
    const r = await running({}, { cues: { enabled: false, volume: 0.1 } })
    loseConnection(r)
    await advance(r, 250)
    latest(r).serverFrame({ ...READY, cues: { enabled: false, volume: 0.1 } })
    // The cue player lifts a volume below the default (see cues.test.ts); the session never gates on `enabled`.
    expect(r.alerts).toEqual(["lost@0.1", "reconnected@0.1"])
  })

  it.each([1001, 1006, 1011, 1012, 1013, 1014, 0])("a running connection closed with %i is a loss", async (code) => {
    const r = await running()
    r.sockets[0].drop(code)
    expect(snapshot(r).status).toBe("connecting")
    expect(r.alerts).toEqual(["lost@0.3"])
  })
})

describe("giving up", () => {
  /** Attempts whose sockets never say `ready` fail on the ready timeout. */
  it("ends voice with a clear error after the give-up time, with the gave-up chime heard before the audio context closes", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, VOICE_RECONNECT_GIVE_UP_MS - 1)
    expect(snapshot(r).status).toBe("connecting")
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(r.sockets.length).toBeGreaterThan(5)
    await advance(r, 1)
    expect(r.alerts).toEqual(["lost@0.3", "gave_up@0.3"])
    expect(snapshot(r)).toMatchObject({ status: "off", error: GAVE_UP_TEXT, notice: null })
    expect(r.tracks[0].stopped).toBe(true)
    // The state changed at once; the audio context waits for the chime to finish.
    expect(r.contexts[0].close).not.toHaveBeenCalled()
    await advance(r, ALERT_MS.gave_up - 1)
    expect(r.contexts[0].close).not.toHaveBeenCalled()
    await advance(r, 200)
    expect(r.contexts[0].close).toHaveBeenCalledTimes(1)
    // Nothing is tried again.
    const opened = r.sockets.length
    await advance(r, 10 * 60_000)
    expect(r.sockets).toHaveLength(opened)
    expect(r.alerts).toEqual(["lost@0.3", "gave_up@0.3"])
  })

  it("lets go of an attempt that never gets ready, after the ready timeout, and tries again after the next wait", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    expect(r.sockets).toHaveLength(2)
    await advance(r, VOICE_READY_TIMEOUT_MS - 1)
    expect(r.sockets[1].isOpen).toBe(true)
    await advance(r, 1)
    expect(r.sockets[1].isOpen).toBe(false)
    expect(r.sockets[1].closed).toMatchObject({ code: 4001 })
    expect(snapshot(r).status).toBe("connecting") // the failed attempt's close does not end voice mode
    await advance(r, VOICE_RECONNECT_BACKOFF_MS[1] - 1)
    expect(r.sockets).toHaveLength(2)
    await advance(r, 1)
    expect(r.sockets).toHaveLength(3)
  })

  it("a ready that arrives after the ready timeout is not heard", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250 + VOICE_READY_TIMEOUT_MS)
    r.sockets[1].serverFrame(READY)
    expect(snapshot(r).status).toBe("connecting")
    expect(r.alerts).toEqual(["lost@0.3"])
  })
})

describe("no chime, no reconnect", () => {
  it("a stop the user asked for", async () => {
    const r = await running()
    r.session.stop()
    await advance(r, 10 * 60_000)
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it("a pause: the close that follows is not a loss, and carrying on needs no chime", async () => {
    const r = await running()
    r.session.pause()
    await advance(r, 60_000)
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
    expect(snapshot(r).status).toBe("user-paused")
  })

  it("a take-over", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "detached", reason: "taken_over" })
    r.sockets[0].drop(1006)
    await advance(r, 60_000)
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
    expect(snapshot(r)).toMatchObject({ status: "off", error: "Voice mode moved to another tab." })
  })

  it("a hang-up by the assistant", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "detached", reason: "ended" })
    r.sockets[0].drop(1006)
    await advance(r, 60_000)
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
    expect(snapshot(r)).toMatchObject({ status: "off", error: null })
  })

  it("a hang-up that arrives as a close with the hung-up mark set", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "detached", reason: "ended" })
    expect(snapshot(r).hungUp).toBe(true)
    expect(r.alerts).toEqual([])
  })

  it("a connection that never reached ready (the first connect fails): it fails as before, with no chime", async () => {
    const r = rig()
    await r.session.start()
    r.sockets[0].drop(1006)
    await advance(r, 60_000)
    expect(snapshot(r)).toMatchObject({ status: "off", error: "Voice connection lost." })
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it("a deliberate close of a running connection", async () => {
    const r = await running()
    r.sockets[0].drop(1000)
    await advance(r, 60_000)
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it("a stop while reconnecting cancels the timers and plays nothing", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    expect(r.sockets).toHaveLength(2)
    r.session.stop()
    expect(snapshot(r)).toMatchObject({ status: "off", error: null })
    await advance(r, 10 * 60_000)
    expect(r.alerts).toEqual(["lost@0.3"]) // the one from the loss itself, nothing after
    expect(r.sockets).toHaveLength(2)
    expect(r.tracks[0].stopped).toBe(true)
  })

  it("a stop in the wait before the first attempt: no attempt is ever made", async () => {
    const r = await running()
    loseConnection(r)
    r.session.stop()
    await advance(r, 10 * 60_000)
    expect(r.sockets).toHaveLength(1)
    expect(r.alerts).toEqual(["lost@0.3"])
  })

  it("a stop while reconnecting has the gateway let go of the conversation it kept", async () => {
    const r = await running()
    loseConnection(r)
    r.session.stop()
    await advance(r, 5_000)
    expect(r.endedSuspended).toEqual(["s1"])
  })
})

describe("a deliberate ending on an attempt", () => {
  it.each([
    [1000, "Voice connection lost."],
    [4401, "You no longer have access to this chat."],
    [4404, "This chat no longer exists."],
    [4409, "Voice mode is already in use on this chat, in another tab or by someone else."],
    [4429, "Too many voice connections are open on this gateway."],
  ])("close %i ends voice mode with its reason and no more attempts", async (code, text) => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    latest(r).drop(code)
    expect(snapshot(r)).toMatchObject({ status: "off", error: text })
    expect(r.tracks[0].stopped).toBe(true)
    await advance(r, VOICE_RECONNECT_GIVE_UP_MS)
    expect(r.sockets).toHaveLength(2)
    expect(r.alerts).toEqual(["lost@0.3"])
  })

  it("a detached frame on an attempt ends voice mode with its reason", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    latest(r).serverFrame({ type: "detached", reason: "access_lost" })
    expect(snapshot(r)).toMatchObject({ status: "off", error: "You no longer have access to this chat." })
    await advance(r, VOICE_RECONNECT_GIVE_UP_MS)
    expect(r.sockets).toHaveLength(2)
    expect(r.alerts).toEqual(["lost@0.3"])
  })
})

describe("network hints", () => {
  it("offline while running is a loss at once, and the old socket is let go with the reconnecting code", async () => {
    const r = await running()
    r.network.window.emit("offline")
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(snapshot(r)).toMatchObject({ status: "connecting", notice: RECONNECTING_NOTICE })
    expect(r.sockets[0].closed).toEqual({ code: 4001, reason: "reconnecting" })
  })

  it("offline again while reconnecting does not chime again", async () => {
    const r = await running()
    r.network.window.emit("offline")
    r.network.window.emit("offline")
    expect(r.alerts).toEqual(["lost@0.3"])
  })

  it("offline before the connection was ready, or after it ended, does nothing", async () => {
    const r = rig()
    await r.session.start()
    r.network.window.emit("offline")
    expect(r.alerts).toEqual([])
    expect(snapshot(r).status).toBe("connecting")
    r.session.stop()
    r.network.window.emit("offline")
    expect(r.alerts).toEqual([])
  })

  it("online while reconnecting skips the wait", async () => {
    const r = await running()
    r.network.window.emit("offline")
    await advance(r, 10)
    expect(r.sockets).toHaveLength(1)
    r.network.window.emit("online")
    expect(r.sockets).toHaveLength(2)
    expect(r.resumeFlags).toEqual([false, true])
    // No second attempt from the timer that was waiting.
    await advance(r, 5_000)
    expect(r.sockets).toHaveLength(2)
  })

  it("online while an attempt is under way does not open another", async () => {
    const r = await running()
    r.network.window.emit("offline")
    await advance(r, 250)
    r.network.window.emit("online")
    expect(r.sockets).toHaveLength(2)
  })

  it("online with the socket open and ping offered sends a ping; a network change does too", async () => {
    const r = await running({}, { ping: true })
    r.network.window.emit("online")
    r.network.connection.emit("change")
    expect(r.sockets[0].frames.filter((f) => f.type === "ping")).toEqual([{ type: "ping", id: 1 }, { type: "ping", id: 2 }])
  })

  it("never pings a gateway that did not offer it", async () => {
    const r = await running()
    r.network.window.emit("online")
    r.network.connection.emit("change")
    expect(r.sockets[0].frames.filter((f) => f.type === "ping")).toEqual([])
  })

  it("a network change while reconnecting pings nothing", async () => {
    const r = await running({}, { ping: true })
    r.network.window.emit("offline")
    r.network.connection.emit("change")
    expect(r.sockets.flatMap((s) => s.frames).filter((f) => f.type === "ping")).toEqual([])
  })

  it("takes the listeners off when voice mode ends, and has none before it starts", async () => {
    const r = rig()
    expect(r.network.listenerCount()).toBe(0)
    await r.session.start()
    expect(r.network.listenerCount()).toBe(3)
    r.sockets[0].serverFrame(READY)
    r.session.stop()
    expect(r.network.listenerCount()).toBe(0)
  })

  it("takes the listeners off when it gives up too", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, VOICE_RECONNECT_GIVE_UP_MS)
    expect(r.network.listenerCount()).toBe(0)
  })
})

/** A connection that goes quiet without a close event, under the real `VoiceSocket`, to drive ping and the watchdog. */
class QuietConnection implements GatewaySocketConnection {
  readyState = GATEWAY_SOCKET_OPEN
  binaryType: BinaryType = "blob"
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  sent: string[] = []
  closeCodes: number[] = []
  addEventListener() {}
  send(data: unknown) { if (typeof data === "string") this.sent.push(data) }
  close(code?: number) { if (code !== undefined) this.closeCodes.push(code) }
  receive(data: unknown) { this.onmessage?.(new MessageEvent("message", { data })) }
  pings() { return this.sent.map((s) => JSON.parse(s) as { type: string; id?: number }).filter((f) => f.type === "ping") }
}

async function overRealSocket(ready: object) {
  const r = rig()
  const connections: QuietConnection[] = []
  const paths: string[] = []
  const deps = (r.session as unknown as { deps: BrowserVoiceDeps }).deps
  deps.openSocket = (id, handlers, mode, resume) => {
    const connection = new QuietConnection()
    connections.push(connection)
    return VoiceSocket.open(id, handlers, { mode, resume, open: (path) => { paths.push(path); return connection } })
  }
  await r.session.start()
  connections[0].receive(JSON.stringify({ ...READY, ...ready }))
  return { r, connections, paths }
}

describe("a ping that goes unanswered", () => {
  it("nothing at all within the ping timeout is a lost connection, and the same path as the watchdog follows", async () => {
    const { r, connections, paths } = await overRealSocket({ ping: true })
    r.network.window.emit("online")
    expect(connections[0].pings()).toEqual([{ type: "ping", id: 1 }])
    await advance(r, VOICE_PING_TIMEOUT_MS - 1)
    expect(snapshot(r).status).toBe("on")
    await advance(r, 1)
    expect(snapshot(r)).toMatchObject({ status: "connecting", notice: RECONNECTING_NOTICE })
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(connections[0].closeCodes).toEqual([4001])
    await advance(r, 250)
    expect(connections).toHaveLength(2)
    expect(paths).toEqual(["/ws/voice/s1", "/ws/voice/s1?resume=1"])
  })

  it("a pong in time keeps the connection", async () => {
    const { r, connections } = await overRealSocket({ ping: true })
    r.network.window.emit("online")
    await advance(r, VOICE_PING_TIMEOUT_MS - 1)
    connections[0].receive(JSON.stringify({ type: "pong", id: 1 }))
    await advance(r, 10 * 60_000)
    expect(snapshot(r).status).toBe("on")
    expect(r.alerts).toEqual([])
  })

  it("any inbound frame, not only a pong, clears the deadline", async () => {
    const { r, connections } = await overRealSocket({ ping: true })
    r.network.window.emit("online")
    await advance(r, 1_000)
    connections[0].receive(JSON.stringify({ type: "vad", speaking: false }))
    await advance(r, 10 * 60_000)
    expect(snapshot(r).status).toBe("on")
  })

  it("a second ping while one waits does not extend the deadline", async () => {
    const { r } = await overRealSocket({ ping: true })
    r.network.window.emit("online")
    await advance(r, 2_000)
    r.network.connection.emit("change")
    await advance(r, VOICE_PING_TIMEOUT_MS - 2_000)
    expect(snapshot(r).status).toBe("connecting")
  })

  it("the keepalive watchdog still takes silence for a lost connection", async () => {
    const { r, connections } = await overRealSocket({ keepaliveMs: 10_000 })
    await advance(r, 30_000)
    expect(snapshot(r)).toMatchObject({ status: "connecting", notice: RECONNECTING_NOTICE })
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(connections[0].closeCodes).toEqual([4001])
  })

  it("a close during the ping wait does not also fire the deadline", async () => {
    const { r, connections } = await overRealSocket({ ping: true })
    r.network.window.emit("online")
    connections[0].onclose?.({ code: 1006, reason: "" } as CloseEvent)
    expect(r.alerts).toEqual(["lost@0.3"])
    await advance(r, VOICE_PING_TIMEOUT_MS * 3)
    expect(r.alerts).toEqual(["lost@0.3"])
  })
})

describe("what the user was saying when the connection was lost", () => {
  it("is said not to be sent when the gateway's voice activity was hearing them, and the partial is cleared", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "vad", speaking: true })
    r.sockets[0].serverFrame({ type: "transcript", utteranceId: "u1", text: "remind me to", final: false })
    loseConnection(r)
    expect(snapshot(r)).toMatchObject({ partial: "", vadSpeaking: false, notice: RECONNECTING_UNSENT_NOTICE })
    await advance(r, 250)
    latest(r).serverFrame(READY)
    // "Reconnecting…" is over, what was lost stays until dismissed.
    expect(snapshot(r)).toMatchObject({ status: "on", partial: "", notice: UNSENT_NOTICE })
    r.session.dismissNotice()
    expect(snapshot(r).notice).toBeNull()
  })

  it("the gateway's voice activity alone counts", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "vad", speaking: true })
    loseConnection(r)
    expect(snapshot(r).notice).toBe(RECONNECTING_UNSENT_NOTICE)
  })

  it("a partial transcript alone counts", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "transcript", utteranceId: "u1", text: "remind me", final: false })
    loseConnection(r)
    expect(snapshot(r).notice).toBe(RECONNECTING_UNSENT_NOTICE)
  })

  it("push-to-talk held counts, and the release afterwards sends nothing", async () => {
    const r = await running({ mode: "push-to-talk" })
    r.session.pttDown()
    loseConnection(r)
    expect(snapshot(r).notice).toBe(RECONNECTING_UNSENT_NOTICE)
    await advance(r, 250)
    latest(r).serverFrame(READY)
    r.session.pttUp()
    expect(latest(r).types()).not.toContain("ptt_up")
  })

  it("is not mentioned when nobody was being heard", async () => {
    const r = await running()
    loseConnection(r)
    expect(snapshot(r).notice).toBe(RECONNECTING_NOTICE)
    await advance(r, 250)
    latest(r).serverFrame(READY)
    expect(snapshot(r).notice).toBeNull()
  })

  it("a completed utterance that was already handed to the session is not called unsent", async () => {
    const r = await running()
    r.sockets[0].serverFrame({ type: "transcript", utteranceId: "u1", text: "what time is it", final: true })
    r.sockets[0].serverFrame({ type: "turn", state: "thinking" })
    loseConnection(r)
    expect(snapshot(r).notice).toBe(RECONNECTING_NOTICE)
  })
})

describe("coming back from a device suspension", () => {
  /** The page was hidden and the socket died while it was away. */
  async function lostWhileHidden() {
    const r = await running()
    r.doc.set("hidden")
    await advance(r, 90_000)
    r.sockets[0].drop(1006)
    return r
  }

  it("with the microphone live and audio running, reconnects with no tap: lost chime, an attempt, then reconnected and a resume", async () => {
    const r = await lostWhileHidden()
    expect(snapshot(r).status).toBe("suspended")
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
    r.doc.set("visible")
    await advance(r, 0)
    expect(snapshot(r)).toMatchObject({ status: "connecting", needsTap: false, notice: RECONNECTING_NOTICE })
    expect(r.alerts).toEqual(["lost@0.3"])
    await advance(r, 250)
    expect(r.sockets).toHaveLength(2)
    expect(r.resumeFlags).toEqual([false, true])
    latest(r).serverFrame(READY)
    expect(snapshot(r)).toMatchObject({ status: "on", needsTap: false })
    expect(r.alerts).toEqual(["lost@0.3", "reconnected@0.3"])
    const resume = latest(r).frames.find((f) => f.type === "resume")
    expect(resume).toMatchObject({ type: "resume" })
    expect((resume as { suspendedMs: number }).suspendedMs).toBeGreaterThanOrEqual(90_000)
    expect(r.startBeeps).toHaveLength(1)
  })

  it("with the microphone dead it still asks for a tap and does not reconnect", async () => {
    const r = await running()
    r.doc.set("hidden")
    r.tracks[0].readyState = "ended"
    r.tracks[0].emit("ended")
    r.micError.value = new DOMException("needs a gesture", "NotAllowedError")
    r.sockets[0].drop(1006)
    r.doc.set("visible")
    await advance(r, 5_000)
    expect(snapshot(r)).toMatchObject({ status: "suspended", needsTap: true })
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it("with the audio context still suspended it asks for a tap and does not reconnect", async () => {
    const r = await lostWhileHidden()
    r.contexts[0].resume.mockImplementation(async () => undefined)
    r.contexts[0].setState("suspended")
    r.doc.set("visible")
    await advance(r, 5_000)
    expect(snapshot(r)).toMatchObject({ status: "suspended", needsTap: true })
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
  })

  it("a socket that is still open on return is resumed as before, with no reconnect", async () => {
    const r = await running()
    r.doc.set("hidden")
    await advance(r, 30_000)
    r.tracks[0].muted = true
    r.tracks[0].emit("mute")
    r.tracks[0].muted = false
    r.doc.set("visible")
    r.tracks[0].emit("unmute")
    await advance(r, 100)
    expect(r.alerts).toEqual([])
    expect(r.sockets).toHaveLength(1)
    expect(r.sockets[0].frames.map((f) => f.type)).toContain("resume")
  })

  it("a socket that closes while the device has suspended the session (muted microphone, page visible) is left for the tap, not reconnected", async () => {
    const r = await running()
    r.tracks[0].muted = true
    r.tracks[0].emit("mute")
    expect(snapshot(r).status).toBe("suspended")
    r.sockets[0].drop(1006)
    await advance(r, 60_000)
    expect(r.sockets).toHaveLength(1)
    expect(r.alerts).toEqual([])
    expect(snapshot(r)).toMatchObject({ status: "suspended", needsTap: true })
  })

  it("a start that never reached ready is not a running connection: a return after its socket died asks for the tap", async () => {
    const r = rig()
    await r.session.start()
    r.doc.set("hidden")
    r.tracks[0].muted = true
    r.tracks[0].emit("mute")
    r.sockets[0].drop(1006)
    r.tracks[0].muted = false
    r.doc.set("visible")
    r.tracks[0].emit("unmute")
    await advance(r, 5_000)
    expect(r.sockets).toHaveLength(1)
    expect(r.alerts).toEqual([])
    expect(snapshot(r).needsTap).toBe(true)
  })

  it("a device suspension while reconnecting stops the attempts; the return starts them again without a second lost chime", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    expect(r.sockets).toHaveLength(2)
    r.doc.set("hidden")
    r.tracks[0].muted = true
    r.tracks[0].emit("mute")
    expect(snapshot(r).status).toBe("suspended")
    await advance(r, VOICE_RECONNECT_GIVE_UP_MS * 2)
    expect(r.sockets).toHaveLength(2) // nothing while the page is away
    expect(snapshot(r).status).toBe("suspended")
    r.tracks[0].muted = false
    r.doc.set("visible")
    r.tracks[0].emit("unmute")
    await advance(r, 300)
    expect(r.sockets).toHaveLength(3)
    latest(r).serverFrame(READY)
    expect(snapshot(r).status).toBe("on")
    expect(r.alerts).toEqual(["lost@0.3", "reconnected@0.3"])
  })
})

describe("the lost chime is per outage", () => {
  it("loss, a suspension that ends the attempts, a tap that gets the gateway ready, then a second loss: the second outage chimes too", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    expect(r.alerts).toEqual(["lost@0.3"])
    r.doc.set("hidden")
    r.tracks[0].muted = true
    r.tracks[0].emit("mute")
    expect(snapshot(r).status).toBe("suspended")
    // The microphone is gone on return, so reconnecting by itself is not possible: a tap.
    r.tracks[0].readyState = "ended"
    r.tracks[0].emit("ended")
    r.micError.value = new DOMException("needs a gesture", "NotAllowedError")
    r.doc.set("visible")
    await advance(r, 5_000)
    expect(snapshot(r)).toMatchObject({ status: "suspended", needsTap: true })
    r.micError.value = null
    await r.session.resumeFromTap()
    latest(r).serverFrame(READY)
    expect(snapshot(r).status).toBe("on")
    expect(r.alerts).toEqual(["lost@0.3"]) // the tap is not a reconnect: no chime for it
    latest(r).drop(1006)
    expect(r.alerts).toEqual(["lost@0.3", "lost@0.3"])
    expect(snapshot(r).status).toBe("connecting")
  })

  it("a suspension return that restarts an abandoned reconnect does not chime a second time", async () => {
    const r = await running()
    loseConnection(r)
    await advance(r, 250)
    r.doc.set("hidden")
    r.tracks[0].muted = true
    r.tracks[0].emit("mute")
    r.tracks[0].muted = false
    r.doc.set("visible")
    r.tracks[0].emit("unmute")
    await advance(r, 300)
    expect(r.alerts).toEqual(["lost@0.3"])
  })
})

describe("a tap while reconnecting", () => {
  it("only makes the next attempt now", async () => {
    const r = await running()
    loseConnection(r)
    await r.session.resumeFromTap()
    expect(r.sockets).toHaveLength(2)
    expect(r.resumeFlags).toEqual([false, true]) // the attempt, not a new start
    expect(r.alerts).toEqual(["lost@0.3"])
    expect(r.contexts).toHaveLength(1)
  })
})
