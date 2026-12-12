import { VOICE_READY_TIMEOUT_MS, VOICE_RECONNECT_BACKOFF_MS, VOICE_RECONNECT_GIVE_UP_MS } from "@hundredfold/gateway-events"
import { voiceLog } from "@/lib/voice-log"

/**
 * Getting a lost connection back without a tap (specs/009-voice-mode/contracts/voice-socket.md, "Network changes").
 * This file holds the timing and the network hints; `session.ts` owns what the loss and the return do to audio and
 * to the screen, and tells this what happened.
 */

/**
 * The close codes of a connection that was lost rather than ended: no close frame (the browser reports 1006), a
 * going-away (1001) and the server-side faults (1011 to 1014). Anything else (1000, 1005, any 44xx, a protocol
 * error) is a deliberate ending, on a running connection and on a reconnect attempt alike.
 */
const LOST_CLOSE_CODES: ReadonlySet<number> = new Set([1001, 1006, 1011, 1012, 1013, 1014])

export function isLostClose(code: number): boolean {
  return code === 0 || LOST_CLOSE_CODES.has(code)
}

export interface ReconnectHost {
  /** Opens one attempt: a socket with `?resume=1`. Its close before `ready` is reported with `attemptFailed`. */
  openAttempt(): void
  /** An attempt took too long to get `ready`: let go of its socket (its close must not be reported). */
  dropAttempt(): void
  /** Nothing worked for `VOICE_RECONNECT_GIVE_UP_MS`. */
  giveUp(): void
}

/**
 * The attempts: each waits its turn in `VOICE_RECONNECT_BACKOFF_MS` (the last repeats), fails when its socket closes
 * before `ready` or `ready` takes more than `VOICE_READY_TIMEOUT_MS`, and the whole thing stops
 * `VOICE_RECONNECT_GIVE_UP_MS` after it began. The `ready` timer starts with the attempt, not when its socket opens: a
 * connection that never opens (a dead route) must not hold an attempt for as long as the browser cares to try.
 */
export class Reconnector {
  private phase: "idle" | "waiting" | "attempting" = "idle"
  private lostAt = 0
  private attempts = 0
  private waitTimer: ReturnType<typeof setTimeout> | null = null
  private readyTimer: ReturnType<typeof setTimeout> | null = null
  private giveUpTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly host: ReconnectHost) {}

  get active(): boolean {
    return this.phase !== "idle"
  }

  /** The connection was lost at `lostAt` (the device's clock, for the `resume` frame): first attempt after the first backoff. */
  start(lostAt: number): void {
    this.cancel()
    this.lostAt = lostAt
    this.attempts = 0
    this.giveUpTimer = setTimeout(() => {
      voiceLog.warn("reconnect_give_up", { attempts: this.attempts })
      this.cancel()
      this.host.giveUp()
    }, VOICE_RECONNECT_GIVE_UP_MS)
    this.scheduleNext()
  }

  /** A network coming back skips the wait before the next attempt. Does nothing while an attempt is under way. */
  skipWait(): void {
    if (this.phase !== "waiting") return
    voiceLog.info("reconnect_skip_wait", { attempts: this.attempts })
    this.attempt()
  }

  /** The attempt's socket closed before `ready`. */
  attemptFailed(): void {
    if (this.phase !== "attempting") return
    this.clearReadyTimer()
    this.scheduleNext()
  }

  /** The attempt got `ready`. Stops everything and says when the connection was lost. */
  succeeded(): number {
    this.cancel()
    return this.lostAt
  }

  cancel(): void {
    this.phase = "idle"
    this.clearWaitTimer()
    this.clearReadyTimer()
    if (this.giveUpTimer !== null) clearTimeout(this.giveUpTimer)
    this.giveUpTimer = null
  }

  private scheduleNext(): void {
    const wait = VOICE_RECONNECT_BACKOFF_MS[Math.min(this.attempts, VOICE_RECONNECT_BACKOFF_MS.length - 1)]
    this.phase = "waiting"
    this.waitTimer = setTimeout(() => this.attempt(), wait)
  }

  private attempt(): void {
    this.clearWaitTimer()
    this.phase = "attempting"
    this.attempts += 1
    voiceLog.info("reconnect_attempt", { attempt: this.attempts })
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null
      voiceLog.warn("reconnect_ready_timeout", { attempt: this.attempts })
      this.host.dropAttempt()
      this.attemptFailed()
    }, VOICE_READY_TIMEOUT_MS)
    try {
      this.host.openAttempt()
    } catch (error) {
      voiceLog.warn("reconnect_open_failed", { attempt: this.attempts, error: error instanceof Error ? error.name : "unknown" })
      this.attemptFailed()
    }
  }

  private clearWaitTimer(): void {
    if (this.waitTimer !== null) clearTimeout(this.waitTimer)
    this.waitTimer = null
  }

  private clearReadyTimer(): void {
    if (this.readyTimer !== null) clearTimeout(this.readyTimer)
    this.readyTimer = null
  }
}

// ── network hints ─────────────────────────────────────────────────────────────

export interface NetworkTarget {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

/** Where the browser says its network changed: `window` (`online`, `offline`) and `navigator.connection` (`change`), where it exists. */
export interface NetworkSource {
  window: NetworkTarget
  connection?: NetworkTarget | null
}

export interface NetworkHints {
  /** The network was lost. */
  offline(): void
  /** A network came (back). */
  online(): void
  /** The connection's type or quality changed (a switch between wifi and mobile data). */
  change(): void
}

export function browserNetworkSource(): NetworkSource | undefined {
  if (typeof window === "undefined") return undefined
  const connection = typeof navigator !== "undefined" ? (navigator as unknown as { connection?: NetworkTarget }).connection : undefined
  return { window, connection: connection ?? null }
}

/** Listens for the hints until the returned function is called. */
export function watchNetwork(source: NetworkSource | undefined, hints: NetworkHints): () => void {
  if (!source) return () => undefined
  const pairs: Array<[NetworkTarget, string, () => void]> = [
    [source.window, "offline", hints.offline],
    [source.window, "online", hints.online],
  ]
  if (source.connection) pairs.push([source.connection, "change", hints.change])
  for (const [target, type, listener] of pairs) target.addEventListener(type, listener)
  return () => { for (const [target, type, listener] of pairs) target.removeEventListener(type, listener) }
}
