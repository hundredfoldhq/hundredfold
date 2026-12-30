import type { HundredfoldNativeBridge } from "@/platform/native-bridge"
import {
  GATEWAY_SOCKET_CLOSED,
  type GatewaySocketConnection,
  type GatewayTransport,
} from "./gateway-transport"
import { GuardedSocket, StaleGatewayGenerationError, quietSocket } from "./native-gateway-socket"
import { nativeErrorMessage } from "./native-error"
import { canStartLocally, reviveLocalGateway } from "./native-local-gateway"
import { gatewayAddressCandidates } from "./gateway-address"
import { endPhoneNotices } from "@/platform/phone-notices"
import { createNativeGatewayTransport, pairNativeGateway } from "./native-gateway-transport"
import {
  loadNativeGatewayProfiles,
  nativeGatewayProfileId,
  persistNativeGatewayProfiles,
  type NativeGatewayProfile,
} from "./native-gateway-profile-storage"

/** The longest a switch waits for the shell to confirm its copy of the record is on disk. */
const DURABLE_WRITE_TIMEOUT_MS = 1500
/** The longest one write to the shell may take before the next is let through behind it. */
const DURABLE_WRITE_ABANDON_MS = 5000
/**
 * A notice the app owes the person, carried across the page starting again after a switch (one read, then
 * gone): removing the gateway in use moves the app to another, and the page that opens on it says why.
 */
const NOTICE_HANDOFF_KEY = "hundredfold.native.gateway-notice"
/** How long the menu waits for a paired gateway to answer its online check. */
const PROBE_TIMEOUT_MS = 4000

export type { NativeGatewayProfile } from "./native-gateway-profile-storage"
export { StaleGatewayGenerationError } from "./native-gateway-socket"

/** What asking a paired gateway whether it answers found. `unpaired`: it answers but no longer accepts this app. */
export type NativeGatewayProbe = "online" | "offline" | "unpaired"

export type NativeGatewayStatus = "ready" | "checking" | "starting" | "switching" | "unreachable"

export interface NativeGatewayProfilesSnapshot {
  profiles: NativeGatewayProfile[]
  activeId?: string
  generation: number
  status: NativeGatewayStatus
  /** The profile a switch is reaching for. Distinct from the one it failed on. */
  switchingProfileId?: string
  /** The profile the last failure was about, whichever kind. Whether the ACTIVE gateway answers is `activeReachable`, never this. */
  failedProfileId?: string
  error?: string
  /** Why the active gateway, which is on this computer, was not started. */
  startError?: string
  /**
   * Something the app did to the selection that the person did not directly ask
   * for, said once so it is never a silent switch. Cleared by the next selection
   * or by `dismissNotice`.
   */
  notice?: string
  /** Whether the ACTIVE gateway has answered since it became active. Storage remembers which gateway was open last, never that it still runs. */
  activeReachable: boolean
}

interface NativeGatewayProfilesOptions {
  bridge: HundredfoldNativeBridge
  storage: Storage
  /** Runs before the active gateway changes, with the gateway being left and the one being opened. */
  beforeCommit?: (change: { from?: string; to?: string }) => void | Promise<void>
  /** Runs once a gateway has been removed, so what is held for it can go too. */
  forgetProfile?: (id: string) => void
  /** Where a second copy of the record goes, to a place that survives the app being killed. */
  durable?: (document: string) => Promise<void>
  /**
   * Runs once the app has moved off the gateway the page was opened for and everything the person asked
   * for has finished (a removal included: its credential is gone by then). The page starts again on the
   * new gateway, so nothing the old one left in memory (an app's code, a cached transcript, a socket)
   * outlives the switch. Not run for the first gateway paired, which has nothing to leave behind.
   * Given the gateway now active.
   */
  afterSwitch?: (activeId: string | undefined) => void
  /** Runs instead where everything the person asked for has finished and this page stays: a switch failed, or was taken back. */
  afterStay?: () => void
}

/** Settles with `work`, or rejects once `ms` have passed; the work is left to finish on its own. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms) })
  try {
    return await Promise.race([work, expired])
  } finally {
    clearTimeout(timer)
  }
}

function recordKey(activeId: string | undefined, profiles: NativeGatewayProfile[]): string {
  return JSON.stringify({ activeId, profiles })
}

function stale(manager: NativeGatewayProfiles, generation: number): boolean {
  return manager.snapshot().generation !== generation
}

/** A reply from the gateway itself: the scheme reached it, so a fallback would only repeat the question. */
function gatewayAnswered(error: unknown): boolean {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
  return code === "pair-rejected"
    || code === "pair-failed"
    || code === "redirect-denied"
    || code === "invalid-request"
}

/** Pair on the first origin that answers. Only a bare local address has a second, http origin. */
async function pairWithFallback(rawOrigin: string, code: string, bridge: NativeGatewayProfilesOptions["bridge"]) {
  const candidates = gatewayAddressCandidates(rawOrigin)
  let lastError: unknown
  for (const [index, origin] of candidates.entries()) {
    try {
      return await pairNativeGateway(origin, code, bridge)
    } catch (error) {
      lastError = error
      if (index === candidates.length - 1 || gatewayAnswered(error)) throw error
    }
  }
  throw lastError
}

export class NativeGatewayProfiles {
  readonly transport: GatewayTransport
  readonly #listeners = new Set<() => void>()
  readonly #sockets = new Set<GatewaySocketConnection>()
  #snapshot: NativeGatewayProfilesSnapshot
  #revision: number
  /** What the last write held, so a status change that leaves the record alone writes nothing. */
  #written: string
  #durable: Promise<void> = Promise.resolve()
  /** Changes of the active gateway wait for the one before, so each hands over the layout of the gateway that is open by then. */
  #changes: Promise<unknown> = Promise.resolve()
  /** Changes queued and not yet settled, and the gateway the latest of them makes active. */
  #queued = 0
  #queuedTarget: string | undefined
  /** Operations the person started that have not finished, and the gateway the page was opened for. */
  #running = 0
  #pageActive: string | undefined

  constructor(private readonly options: NativeGatewayProfilesOptions) {
    const stored = loadNativeGatewayProfiles(options.storage)
    this.#snapshot = {
      profiles: stored.profiles,
      activeId: stored.activeId,
      generation: 0,
      status: "ready",
      activeReachable: false,
      notice: stored.lostActive
        ? "The workspace you last used is no longer paired. Choose a workspace to continue."
        : undefined,
    }
    this.#revision = stored.revision
    this.#pageActive = stored.activeId
    const handedOver = takeNoticeHandoff(options.storage, stored.activeId)
    if (handedOver && !this.#snapshot.notice) this.#snapshot = { ...this.#snapshot, notice: handedOver }
    // A record read from the old key is not yet written under the new one.
    this.#written = stored.migrated ? "" : recordKey(stored.activeId, stored.profiles)
    this.transport = this.#createTransport()
    // Loading must not write: a record that could not be read would otherwise be
    // replaced by the empty one. Only a record read from the old key has to be saved.
    if (stored.migrated) this.#persist()
  }

  snapshot = (): NativeGatewayProfilesSnapshot => this.#snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  pair(rawOrigin: string, code: string, options: { activate?: boolean } = {}): Promise<NativeGatewayProfile> {
    return this.#operation(() => this.#pair(rawOrigin, code, options))
  }

  select(id: string): Promise<void> {
    return this.#operation(() => this.#select(id))
  }

  remove(id: string): Promise<void> {
    return this.#operation(() => this.#remove(id))
  }

  async #operation<T>(work: () => Promise<T>): Promise<T> {
    this.#running += 1
    try {
      return await work()
    } finally {
      this.#running -= 1
      if (this.#running === 0) this.#settleSwitch()
    }
  }

  /**
   * Whether the active gateway is no longer the one the page was opened for. The page then shows nothing of
   * either until it starts again: what it holds in memory, and anything it would write, is the old one's.
   */
  leavingPage = (): boolean => this.#pageActive !== undefined && this.#snapshot.activeId !== this.#pageActive

  /** The gateway that will be active once every change the person has asked for has run. */
  nextActiveId = (): string | undefined => this.#endOfQueue()

  /** Whether making `id` the active gateway ends with the page starting again. */
  restartsOn(id: string): boolean {
    return this.options.afterSwitch !== undefined && this.#pageActive !== undefined && id !== this.#pageActive
  }

  /** Whether this page will start again on another gateway: it shows nothing, and reaches no gateway, until then. */
  #restarting(): boolean {
    return this.options.afterSwitch !== undefined && this.leavingPage()
  }

  /** Once nothing the person asked for is still running: if the page's gateway is no longer the active one, say so. */
  #settleSwitch(): void {
    if (!this.leavingPage() || !this.options.afterSwitch) {
      // The first gateway paired, or nobody to start the page again: this page is the active gateway's now.
      this.#pageActive = this.#snapshot.activeId
      this.options.afterStay?.()
      return
    }
    // The page is left as the old gateway's until it starts again, so it keeps showing the switch. What it
    // still has to tell the person goes over to the page that starts on the new gateway.
    if (this.#snapshot.notice) handNoticeOver(this.options.storage, this.#snapshot.activeId, this.#snapshot.notice)
    this.options.afterSwitch(this.#snapshot.activeId)
  }

  async #pair(rawOrigin: string, code: string, options: { activate?: boolean }): Promise<NativeGatewayProfile> {
    const receipt = await pairWithFallback(rawOrigin, code, this.options.bridge)
    const transport = createNativeGatewayTransport(receipt.origin, this.options.bridge)
    const state = await this.#authState(transport)
    const name = await this.#gatewayName(transport, state.instance)
    const profile: NativeGatewayProfile = {
      id: nativeGatewayProfileId(receipt.origin),
      origin: receipt.origin,
      name,
      deviceId: receipt.device.id,
    }
    const profiles = [...this.#snapshot.profiles.filter((entry) => entry.id !== profile.id), profile]
    this.#update({ ...this.#snapshot, profiles })
    if (options.activate || !this.#snapshot.activeId) await this.#commit(profile.id)
    else await this.#flushDurable()
    return profile
  }

  async #select(id: string): Promise<void> {
    // Already where the queue ends. Compared with the last change queued rather than the active
    // gateway: picking A again while a switch to B is still running has to come back to A.
    if (id === this.#endOfQueue()) return
    const profile = this.#profile(id)
    // What the phone holds was set for the gateway now in use, and a read of its calendar still coming must not set it after.
    // Not waited on: the selection must not change order because of the phone.
    if (this.#snapshot.activeId && this.#snapshot.activeId !== id) void endPhoneNotices(this.options.bridge.phoneNotices)
    this.#update({ ...this.#snapshot, status: "switching", switchingProfileId: id, failedProfileId: undefined, error: undefined, notice: undefined })
    // The generation this selection created, taken before any await: a later
    // selection that commits meanwhile must not be mistaken for this one.
    const generation = await this.#commit(id, false)
    // The page starts again on this gateway once the switch has finished, and checks that it answers then.
    if (this.options.afterSwitch && this.leavingPage()) return
    try {
      await this.#authState(createNativeGatewayTransport(profile.origin, this.options.bridge))
      // Validation is asynchronous: removal wins if it landed while the candidate answered.
      this.#profile(id)
      if (stale(this, generation)) throw new StaleGatewayGenerationError()
      this.#update({ ...this.#snapshot, status: "ready", switchingProfileId: undefined, activeReachable: true })
    } catch (error) {
      const reason = nativeErrorMessage(error, "Gateway is unreachable")
      if (!stale(this, generation)) {
        this.#update({ ...this.#snapshot, status: "unreachable", switchingProfileId: undefined, failedProfileId: id, error: reason, activeReachable: false })
      }
      throw error
    }
  }

  /**
   * Prove the remembered last-active gateway still answers before the app mounts
   * against it, so a gateway that is simply gone reads as an honest native state
   * that still offers the other paired gateways, not as an unpaired browser.
   */
  async verifyActive(): Promise<void> {
    const id = this.#snapshot.activeId
    if (!id) return
    const generation = this.#snapshot.generation
    this.#update({ ...this.#snapshot, status: "checking", switchingProfileId: undefined, failedProfileId: undefined, error: undefined, startError: undefined })
    let failure = await this.#ask(id)
    let startError: string | undefined
    // A gateway on this computer that does not answer is started, then asked once more.
    if (failure && !stale(this, generation)) {
      const revival = await reviveLocalGateway(this.options.bridge, this.#profile(id), () => {
        if (!stale(this, generation)) this.#update({ ...this.#snapshot, status: "starting" })
      })
      startError = revival.reason
      if (revival.answers && !stale(this, generation)) failure = await this.#ask(id)
    }
    // The answer is about the gateway that was active when it was asked. If the
    // selection moved on meanwhile, it says nothing about the one now active.
    if (stale(this, generation)) return
    if (!failure) {
      this.#update({ ...this.#snapshot, status: "ready", failedProfileId: undefined, error: undefined, activeReachable: true })
      return
    }
    const reason = nativeErrorMessage(failure.error, "Gateway is unreachable")
    this.#update({ ...this.#snapshot, status: "unreachable", failedProfileId: id, error: reason, startError, activeReachable: false })
  }

  /** Asks a paired gateway whether it lets this app in: nothing when it does, what went wrong when it does not. */
  async #ask(id: string): Promise<{ error: unknown } | undefined> {
    try {
      await this.#authState(createNativeGatewayTransport(this.#profile(id).origin, this.options.bridge))
      return undefined
    } catch (error) {
      return { error }
    }
  }

  async #remove(id: string): Promise<void> {
    const profile = this.#profile(id)
    const remaining = this.#snapshot.profiles.filter((entry) => entry.id !== id)
    const wasActive = id === this.#snapshot.activeId
    let fallback: NativeGatewayProfile | undefined
    if (wasActive) {
      fallback = remaining[0]
      if (fallback) await this.#select(fallback.id)
      else await this.#commit(undefined)
    }
    const failed = this.#snapshot.failedProfileId === id ? undefined : this.#snapshot.failedProfileId
    this.#update({
      ...this.#snapshot,
      profiles: remaining,
      failedProfileId: failed,
      error: failed ? this.#snapshot.error : undefined,
      status: !failed && this.#snapshot.activeReachable ? "ready" : this.#snapshot.status,
      // Removing the workspace in use moves the app to another one. Say so.
      notice: fallback ? `Switched to ${fallback.name} because ${profile.name} was removed.` : this.#snapshot.notice,
    })
    await this.#flushDurable()
    this.options.forgetProfile?.(id)
    // Notifications the phone holds were set for this gateway's calendar.
    if (wasActive) await endPhoneNotices(this.options.bridge.phoneNotices)
    await this.options.bridge.forget({ target: { origin: profile.origin } })
  }

  /**
   * Re-check the ACTIVE gateway. Selection commits before its reachability
   * probe, so an unreachable chosen profile owns Retry and this reaches it.
   */
  async retry(): Promise<void> {
    const id = this.#snapshot.activeId
    if (!id) return
    const profile = this.#profile(id)
    // On this computer a retry is the whole check again, a start included.
    if (canStartLocally(this.options.bridge, profile.origin)) return this.verifyActive()
    await this.#authState(createNativeGatewayTransport(profile.origin, this.options.bridge))
    this.#update({ ...this.#snapshot, status: "ready", failedProfileId: undefined, error: undefined, activeReachable: true })
  }

  /**
   * Ask a paired gateway whether it answers, for the menu's online state. Changes nothing.
   * It sends one `GET /api/auth/state` to that gateway's own origin, through the shell, which
   * attaches only that origin's stored credential: the token stays in the shell and never goes
   * to another origin. It gives up after `PROBE_TIMEOUT_MS` and reads as offline, so a gateway that
   * does not answer cannot hold the menu on "checking".
   */
  async probe(id: string): Promise<NativeGatewayProbe> {
    const transport = createNativeGatewayTransport(this.#profile(id).origin, this.options.bridge)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<NativeGatewayProbe>((resolve) => {
      timer = setTimeout(() => resolve("offline"), PROBE_TIMEOUT_MS)
    })
    const answer = this.#authState(transport).then(
      (): NativeGatewayProbe => "online",
      (error): NativeGatewayProbe => {
        const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
        const message = nativeErrorMessage(error, "")
        return code === "not-paired" || message === "Gateway is not paired" || message.endsWith("(401)") ? "unpaired" : "offline"
      },
    )
    try {
      return await Promise.race([answer, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  dismissNotice(): void {
    if (this.#snapshot.notice) this.#update({ ...this.#snapshot, notice: undefined })
  }

  /** Resolves once the shell has the latest record on disk, or after a bounded wait if it cannot say. */
  flush(): Promise<void> {
    return this.#flushDurable()
  }

  #createTransport(): GatewayTransport {
    const manager = this
    return {
      get profile() { return manager.#activeTransport().profile },
      httpUrl(path) { return manager.#activeTransport().httpUrl(path) },
      socketUrl(path) { return manager.#activeTransport().socketUrl(path) },
      openSocket(path) {
        if (manager.#restarting()) return quietSocket()
        const generation = manager.#snapshot.generation
        const inner = manager.#activeTransport().openSocket(path)
        let socket!: GuardedSocket
        socket = new GuardedSocket(
          inner,
          () => !stale(manager, generation),
          () => manager.#sockets.delete(socket),
        )
        manager.#sockets.add(socket)
        return socket
      },
      async request(path, init) {
        // A page about to start again on another gateway reaches neither: its ids are the old gateway's.
        if (manager.#restarting()) throw new StaleGatewayGenerationError()
        const generation = manager.#snapshot.generation
        const response = await manager.#activeTransport().request(path, init)
        if (stale(manager, generation)) throw new StaleGatewayGenerationError()
        return response
      },
      navigate() {
        throw new Error("Native workspace switching must select a paired profile")
      },
    }
  }

  #activeTransport(): GatewayTransport {
    const id = this.#snapshot.activeId
    if (!id) throw new Error("No native gateway profile is active")
    return createNativeGatewayTransport(this.#profile(id).origin, this.options.bridge)
  }

  #profile(id: string): NativeGatewayProfile {
    const profile = this.#snapshot.profiles.find((entry) => entry.id === id)
    if (!profile) throw new Error(`Unknown native gateway profile: ${id}`)
    return profile
  }

  async #authState(transport: GatewayTransport): Promise<{ authenticated: boolean; instance?: string }> {
    const response = await transport.request("/api/auth/state", { method: "GET" })
    if (!response.ok) throw new Error(`Gateway access check failed (${response.status})`)
    const state = await response.json() as { authenticated?: boolean; authRequired?: boolean; instance?: string }
    if (state.authRequired && !state.authenticated) throw new Error("Gateway is not paired")
    return { authenticated: state.authenticated === true || state.authRequired === false, instance: state.instance }
  }

  async #gatewayName(transport: GatewayTransport, instance?: string): Promise<string> {
    try {
      const response = await transport.request("/api/onboarding", { method: "GET" })
      if (response.ok) {
        const onboarding = await response.json() as { portalName?: string; companyName?: string }
        const configured = onboarding.portalName?.trim() || onboarding.companyName?.trim()
        if (configured) return configured
      }
    } catch {
      // Identity enrichment is optional; the authenticated instance is enough.
    }
    return instance?.trim() || new URL(transport.profile.origin).host
  }

  /**
   * Lets the host move what belongs to the gateway being left out of the way of the one being
   * opened. If the gateway being opened was removed meanwhile, the host puts it all back.
   */
  async #prepareChange(to: string | undefined): Promise<void> {
    const from = this.#snapshot.activeId
    await this.options.beforeCommit?.({ from, to })
    if (!to) return
    try {
      this.#profile(to)
    } catch (error) {
      await this.options.beforeCommit?.({ from: to, to: from })
      this.options.forgetProfile?.(to)
      throw error
    }
  }

  /** Makes `activeId` the active workspace and resolves with the generation that made it so. Changes run one at a time. */
  #commit(activeId: string | undefined, activeReachable = activeId !== undefined): Promise<number> {
    this.#queued += 1
    this.#queuedTarget = activeId
    const run = this.#changes
      .then(() => this.#commitNow(activeId, activeReachable))
      .finally(() => {
        this.#queued -= 1
      })
    this.#changes = run.catch(() => {})
    return run
  }

  /** The gateway that will be active once every queued change has run. */
  #endOfQueue(): string | undefined {
    return this.#queued > 0 ? this.#queuedTarget : this.#snapshot.activeId
  }

  async #commitNow(activeId: string | undefined, activeReachable: boolean): Promise<number> {
    await this.#prepareChange(activeId)
    const generation = this.#snapshot.generation + 1
    this.#snapshot = {
      ...this.#snapshot,
      activeId,
      generation,
      // A new selection answers whatever the old one left unsaid.
      notice: undefined,
      status: activeId !== undefined && !activeReachable ? "switching" : "ready",
      startError: undefined,
      switchingProfileId: activeReachable ? undefined : activeId,
      failedProfileId: undefined,
      error: undefined,
      activeReachable,
    }
    for (const socket of this.#sockets) {
      if (socket.readyState !== GATEWAY_SOCKET_CLOSED) socket.close(1000, "Gateway profile changed")
    }
    this.#sockets.clear()
    this.#persist()
    // A page that will start again is told at once, so it stops showing the app before the old tree can act
    // on the new gateway. The record still reaches disk before the page starts again: that waits for the
    // whole operation.
    if (this.#restarting()) this.#emit()
    // The selection is what the person will find on the next launch, so it is on
    // disk before the app shows it as made.
    await this.#flushDurable()
    this.#emit()
    return generation
  }

  #update(snapshot: NativeGatewayProfilesSnapshot): void {
    this.#snapshot = snapshot
    this.#persist()
    this.#emit()
  }

  #persist(): void {
    const key = recordKey(this.#snapshot.activeId, this.#snapshot.profiles)
    if (key === this.#written) return
    this.#written = key
    const document = persistNativeGatewayProfiles(this.options.storage, {
      revision: ++this.#revision,
      activeId: this.#snapshot.activeId,
      profiles: this.#snapshot.profiles,
    })
    const durable = this.options.durable
    if (!durable) return
    // One write at a time, in order, so a slow earlier write can never land after a later one.
    this.#durable = this.#durable.then(() => withTimeout(durable(document), DURABLE_WRITE_ABANDON_MS)).catch((error: unknown) => {
      console.warn("[native-gateway] the shell could not save the workspace record", error)
    })
  }

  async #flushDurable(): Promise<void> {
    if (!this.options.durable) return
    await withTimeout(this.#durable, DURABLE_WRITE_TIMEOUT_MS).catch(() => {})
  }

  #emit(): void {
    for (const listener of this.#listeners) listener()
  }
}

export function createNativeGatewayProfiles(options: NativeGatewayProfilesOptions): NativeGatewayProfiles {
  return new NativeGatewayProfiles(options)
}

function handNoticeOver(storage: Storage, activeId: string | undefined, notice: string): void {
  try {
    storage.setItem(NOTICE_HANDOFF_KEY, JSON.stringify({ activeId, notice }))
  } catch {
    // Storage that cannot be written loses the notice, never the switch.
  }
}

/** The notice handed over for the gateway now active, if any. Read once: it is removed whatever it says. */
function takeNoticeHandoff(storage: Storage, activeId: string | undefined): string | undefined {
  try {
    const raw = storage.getItem(NOTICE_HANDOFF_KEY)
    if (raw === null) return undefined
    storage.removeItem(NOTICE_HANDOFF_KEY)
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return undefined
    const { activeId: target, notice } = parsed as { activeId?: unknown; notice?: unknown }
    return target === activeId && typeof notice === "string" ? notice : undefined
  } catch {
    return undefined
  }
}
