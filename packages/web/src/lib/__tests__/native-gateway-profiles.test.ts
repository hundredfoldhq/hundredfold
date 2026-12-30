import { beforeEach, describe, expect, it, vi } from "vitest"
import type { NativeResponsePayload } from "@/platform/native-bridge"
import {
  StaleGatewayGenerationError,
  createNativeGatewayProfiles,
} from "../native-gateway-profiles"
import { MemoryStorage, bridgeFixture, deferred, response } from "./native-gateway-fixtures"

describe("native gateway profiles", () => {
  beforeEach(() => vi.restoreAllMocks())

  it("pairs a second exact-port profile without activating it", async () => {
    const { bridge } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })

    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha-code", { activate: true })
    const generation = profiles.snapshot().generation
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta-code")

    expect(profiles.snapshot()).toMatchObject({ activeId: alpha.id, generation })
    expect(profiles.snapshot().profiles).toEqual([alpha, beta])
    expect(bridge.pair).toHaveBeenNthCalledWith(2, {
      target: { origin: "http://127.0.0.1:7780" },
      code: "beta-code",
    })
  })

  it("pairs a typed bare address and tries https before falling back to http for a local host", async () => {
    const { bridge } = bridgeFixture()
    const pair = vi.mocked(bridge.pair)
    pair.mockRejectedValueOnce({ code: "transport-failed", message: "The gateway request failed" })
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })

    const profile = await profiles.pair("  localhost:7779/  ", "alpha-code", { activate: true })

    expect(pair.mock.calls.map(([input]) => input.target.origin)).toEqual([
      "https://localhost:7779",
      "http://localhost:7779",
    ])
    expect(profile.origin).toBe("http://localhost:7779")
  })

  it("normalises a full URL with a path before pairing and never downgrades a public bare domain", async () => {
    const { bridge } = bridgeFixture()
    const pair = vi.mocked(bridge.pair)
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })

    await profiles.pair(" https://gateway.example.com/todos/ ", "alpha-code")
    expect(pair).toHaveBeenCalledWith({
      target: { origin: "https://gateway.example.com" },
      code: "alpha-code",
    })

    pair.mockClear()
    pair.mockRejectedValueOnce({ code: "transport-failed", message: "The gateway request failed" })
    await expect(profiles.pair("gateway.example.com", "alpha-code")).rejects.toMatchObject({ code: "transport-failed" })
    expect(pair.mock.calls.map(([input]) => input.target.origin)).toEqual(["https://gateway.example.com"])
  })

  it.each(["pair-rejected", "pair-failed", "redirect-denied", "invalid-request"])(
    "stops after the gateway replies with %s instead of retrying http",
    async (code) => {
      const { bridge } = bridgeFixture()
      const pair = vi.mocked(bridge.pair)
      const error = { code, message: "The gateway answered" }
      pair.mockRejectedValueOnce(error)
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })

      await expect(profiles.pair("localhost:7779", "alpha-code")).rejects.toBe(error)

      expect(pair).toHaveBeenCalledTimes(1)
      expect(pair).toHaveBeenCalledWith({ target: { origin: "https://localhost:7779" }, code: "alpha-code" })
    },
  )

  it("rejects with the last error when both local candidates fail to reach a gateway", async () => {
    const { bridge } = bridgeFixture()
    const pair = vi.mocked(bridge.pair)
    const first = { code: "transport-failed", message: "The gateway request failed" }
    const second = { code: "transport-failed", message: "The gateway request failed on http too" }
    pair.mockRejectedValueOnce(first).mockRejectedValueOnce(second)
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })

    await expect(profiles.pair("localhost:7779", "alpha-code")).rejects.toBe(second)
    expect(pair.mock.calls.map(([input]) => input.target.origin)).toEqual([
      "https://localhost:7779",
      "http://localhost:7779",
    ])
  })

  it("refuses a malformed gateway address before calling the shell, with the accepted formats", async () => {
    const { bridge } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })

    await expect(profiles.pair("not a url", "alpha-code")).rejects.toThrow(/Invalid gateway address\. Enter .*https:\/\/gateway\.example\.com/)
    expect(bridge.pair).not.toHaveBeenCalled()
  })

  it("switches A to B to A while preserving the exact active identity", async () => {
    const { bridge } = bridgeFixture()
    const storage = new MemoryStorage()
    const beforeCommit = vi.fn(async () => {})
    const profiles = createNativeGatewayProfiles({ bridge, storage, beforeCommit })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")

    await profiles.select(beta.id)
    expect(profiles.snapshot()).toMatchObject({ activeId: beta.id, generation: 2 })
    expect(profiles.transport.profile.origin).toBe("http://127.0.0.1:7780")
    await profiles.select(alpha.id)
    expect(profiles.snapshot()).toMatchObject({ activeId: alpha.id, generation: 3 })
    expect(profiles.transport.profile.origin).toBe("http://127.0.0.1:7779")
    expect(beforeCommit).toHaveBeenCalledTimes(3)

    const restored = createNativeGatewayProfiles({ bridge, storage })
    expect(restored.snapshot().activeId).toBe(alpha.id)
  })

  it("takes the phone's notices back when the active gateway changes or is removed", async () => {
    const { bridge: base } = bridgeFixture()
    const cancel = vi.fn(async (_ids: number[]) => undefined)
    const bridge = { ...base, phoneNotices: {
      permission: async () => "granted" as const, requestPermission: async () => "granted" as const, createChannel: async () => undefined,
      pending: async () => [{ id: 7 }], schedule: async () => undefined, cancel, removeShown: async () => undefined, onOpen: async () => () => undefined,
    } }
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    expect(cancel).not.toHaveBeenCalled()
    await profiles.select(beta.id)
    expect(cancel).toHaveBeenCalledWith([7])
    cancel.mockClear()
    await profiles.remove(beta.id)
    expect(cancel).toHaveBeenCalledWith([7])
    expect(profiles.snapshot().activeId).toBe(alpha.id)
  })

  it("quarantines a REST response and WebSocket frame delivered after a switch", async () => {
    const { bridge, requests, streams } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    const late = deferred<NativeResponsePayload>()
    requests.mockImplementationOnce(() => late.promise)
    const pending = profiles.transport.request("/api/sessions")
    const frames = vi.fn()
    const socket = profiles.transport.openSocket("/ws")
    socket.onmessage = frames
    await vi.waitFor(() => expect(streams.size).toBe(1))
    const alphaStream = [...streams.values()][0]!

    await profiles.select(beta.id)
    late.resolve(response({ sessions: [{ id: "alpha-only" }] }))
    alphaStream({ event: "message", streamId: "stream-1", text: JSON.stringify({ event: "sessions:changed" }) })

    await expect(pending).rejects.toBeInstanceOf(StaleGatewayGenerationError)
    expect(frames).not.toHaveBeenCalled()
    expect(profiles.snapshot().activeId).toBe(beta.id)
    expect(alpha.id).not.toBe(beta.id)
  })

  it("delivers a binary frame in the form the page asked for through the profile transport's socket", async () => {
    const { bridge, streams } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const socket = profiles.transport.openSocket("/ws/pty/session-1")
    socket.binaryType = "arraybuffer"
    const received: unknown[] = []
    socket.onmessage = (event) => received.push(event.data)
    await vi.waitFor(() => expect(streams.size).toBe(1))
    const stream = [...streams.values()][0]!

    stream({ event: "message", streamId: "stream-1", bytesBase64: btoa("prompt$ ") })

    expect(socket.binaryType).toBe("arraybuffer")
    expect(received).toHaveLength(1)
    expect(received[0]).toBeInstanceOf(ArrayBuffer)
    expect(new TextDecoder().decode(received[0] as ArrayBuffer)).toBe("prompt$ ")
  })

  it("quarantines a REST response and WebSocket frame delivered after switching back", async () => {
    const { bridge, requests, streams } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    await profiles.select(beta.id)
    const late = deferred<NativeResponsePayload>()
    requests.mockImplementationOnce(() => late.promise)
    const pending = profiles.transport.request("/api/sessions")
    const frames = vi.fn()
    const socket = profiles.transport.openSocket("/ws")
    socket.onmessage = frames
    await vi.waitFor(() => expect(streams.size).toBe(1))
    const betaStream = [...streams.values()][0]!

    await profiles.select(alpha.id)
    late.resolve(response({ sessions: [{ id: "beta-only" }] }))
    betaStream({ event: "message", streamId: "stream-1", text: JSON.stringify({ event: "sessions:changed" }) })

    await expect(pending).rejects.toBeInstanceOf(StaleGatewayGenerationError)
    expect(frames).not.toHaveBeenCalled()
    expect(profiles.snapshot().activeId).toBe(alpha.id)
  })

  it("removes only the requested inactive profile and keeps the active profile intact", async () => {
    const { bridge } = bridgeFixture()
    const storage = new MemoryStorage()
    const profiles = createNativeGatewayProfiles({ bridge, storage })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")

    await profiles.remove(beta.id)

    expect(profiles.snapshot()).toMatchObject({ activeId: alpha.id, profiles: [alpha] })
    expect(bridge.forget).toHaveBeenCalledWith({ target: { origin: beta.origin } })
    expect(profiles.transport.profile.origin).toBe(alpha.origin)
  })

  it("keeps the active profile authenticated, connected, and stored when the other is removed", async () => {
    const { bridge, requests, streams } = bridgeFixture()
    const storage = new MemoryStorage()
    const profiles = createNativeGatewayProfiles({ bridge, storage })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    const frames = vi.fn()
    const socket = profiles.transport.openSocket("/ws")
    socket.onmessage = frames
    await vi.waitFor(() => expect(streams.size).toBe(1))
    const alphaStream = [...streams.values()][0]!

    await profiles.remove(beta.id)

    // Authentication: only beta's credential is revoked, and alpha still answers.
    expect(bridge.forget).toHaveBeenCalledTimes(1)
    expect(bridge.forget).toHaveBeenCalledWith({ target: { origin: beta.origin } })
    const state = await profiles.transport.request("/api/auth/state")
    expect(state.ok).toBe(true)
    expect(requests).toHaveBeenLastCalledWith(expect.objectContaining({ target: { origin: alpha.origin } }))

    // Connection state: removing an inactive profile never quarantines alpha's live socket.
    alphaStream({ event: "message", streamId: "stream-1", text: JSON.stringify({ event: "sessions:changed" }) })
    expect(frames).toHaveBeenCalledTimes(1)

    // Cached data: the persisted store still restores alpha, and only alpha.
    expect(createNativeGatewayProfiles({ bridge, storage }).snapshot()).toMatchObject({
      activeId: alpha.id,
      profiles: [alpha],
    })
  })

  it("commits an unreachable selection and retries that selected profile", async () => {
    const { bridge, requests } = bridgeFixture()
    const storage = new MemoryStorage()
    const profiles = createNativeGatewayProfiles({ bridge, storage })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    requests.mockRejectedValueOnce(new TypeError("connection refused"))

    await expect(profiles.select(beta.id)).rejects.toThrow("connection refused")

    expect(profiles.snapshot()).toMatchObject({
      activeId: beta.id,
      status: "unreachable",
      failedProfileId: beta.id,
      activeReachable: false,
    })
    expect(profiles.transport.profile.origin).toBe(beta.origin)
    expect(createNativeGatewayProfiles({ bridge, storage }).snapshot().activeId).toBe(beta.id)

    await profiles.retry()

    expect(requests).toHaveBeenLastCalledWith(expect.objectContaining({ target: { origin: beta.origin } }))
    expect(profiles.snapshot()).toMatchObject({ activeId: beta.id, status: "ready", activeReachable: true })
    expect(alpha.id).not.toBe(beta.id)
  })

  it("names the profile a switch is reaching for while the switch is in flight", async () => {
    const { bridge, requests } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    const validation = deferred<NativeResponsePayload>()
    requests.mockImplementationOnce(() => validation.promise)

    const selecting = profiles.select(beta.id)
    expect(profiles.snapshot()).toMatchObject({ status: "switching", switchingProfileId: beta.id, activeId: alpha.id })

    validation.resolve(response({ authRequired: true, authenticated: true, instance: "beta" }))
    await selecting
    expect(profiles.snapshot().switchingProfileId).toBeUndefined()
  })

  it("reports a remembered gateway that no longer answers instead of trusting storage", async () => {
    const { bridge, requests } = bridgeFixture()
    const storage = new MemoryStorage()
    const alpha = await createNativeGatewayProfiles({ bridge, storage }).pair("http://127.0.0.1:7779", "alpha", { activate: true })

    // A reload: the profile is remembered, the gateway behind it is gone.
    const reloaded = createNativeGatewayProfiles({ bridge, storage })
    expect(reloaded.snapshot()).toMatchObject({ activeId: alpha.id, activeReachable: false })
    requests.mockRejectedValueOnce(new TypeError("connection refused"))

    await expect(reloaded.verifyActive()).resolves.toBeUndefined()

    expect(reloaded.snapshot()).toMatchObject({
      activeId: alpha.id,
      status: "unreachable",
      failedProfileId: alpha.id,
      activeReachable: false,
      error: "connection refused",
    })
  })

  it("keeps the shell's own reason when a { code, message } rejection fails a switch or the startup check", async () => {
    const { bridge, requests } = bridgeFixture()
    const storage = new MemoryStorage()
    const profiles = createNativeGatewayProfiles({ bridge, storage })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    const rejection = { code: "transport-failed", message: "The gateway request failed" }

    requests.mockRejectedValueOnce(rejection)
    await expect(profiles.select(beta.id)).rejects.toBe(rejection)
    expect(profiles.snapshot()).toMatchObject({ failedProfileId: beta.id, error: "The gateway request failed" })

    const reloaded = createNativeGatewayProfiles({ bridge, storage })
    requests.mockRejectedValueOnce({ code: "not-paired", message: "This gateway profile is not paired" })
    await reloaded.verifyActive()
    expect(reloaded.snapshot()).toMatchObject({ status: "unreachable", error: "This gateway profile is not paired" })

    requests.mockRejectedValueOnce({ code: "x" })
    await reloaded.verifyActive()
    expect(reloaded.snapshot().error).toBe("Gateway is unreachable")
    expect(alpha.id).not.toBe(beta.id)
  })

  it("proves a remembered gateway that still answers", async () => {
    const { bridge, storage } = { ...bridgeFixture(), storage: new MemoryStorage() }
    await createNativeGatewayProfiles({ bridge, storage }).pair("http://127.0.0.1:7779", "alpha", { activate: true })

    const reloaded = createNativeGatewayProfiles({ bridge, storage })
    await reloaded.verifyActive()

    expect(reloaded.snapshot()).toMatchObject({ status: "ready", activeReachable: true, failedProfileId: undefined })
  })

  it("retries the newly active profile after a failed switch", async () => {
    const { bridge, requests } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    await profiles.select(beta.id)
    requests.mockRejectedValueOnce(new TypeError("connection refused"))
    await expect(profiles.select(alpha.id)).rejects.toThrow("connection refused")

    await profiles.retry()

    expect(requests).toHaveBeenLastCalledWith(expect.objectContaining({ target: { origin: alpha.origin } }))
    expect(profiles.snapshot()).toMatchObject({ activeId: alpha.id, status: "ready", activeReachable: true })
  })

  it("does not strand a retry when the profile a failed switch named is removed", async () => {
    const { bridge, requests } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    requests.mockRejectedValueOnce(new TypeError("connection refused"))
    await expect(profiles.select(beta.id)).rejects.toThrow("connection refused")

    await profiles.remove(beta.id)

    expect(profiles.snapshot()).toMatchObject({ status: "ready", failedProfileId: undefined, error: undefined })
    await expect(profiles.retry()).resolves.toBeUndefined()
    expect(requests).toHaveBeenLastCalledWith(expect.objectContaining({ target: { origin: alpha.origin } }))
  })

  it("cannot activate a profile removed while its selection check is in flight", async () => {
    const { bridge, requests } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    const validation = deferred<NativeResponsePayload>()
    requests.mockImplementationOnce(() => validation.promise)

    const selecting = profiles.select(beta.id)
    await profiles.remove(beta.id)
    validation.resolve(response({ authRequired: true, authenticated: true, instance: "beta" }))

    await expect(selecting).rejects.toThrow(`Unknown native gateway profile: ${beta.id}`)
    expect(profiles.snapshot()).toMatchObject({ activeId: alpha.id, profiles: [alpha] })
  })

  describe("starting the page again after a switch", () => {
    it("asks once the switch has finished, and not for the first gateway paired", async () => {
      const { bridge } = bridgeFixture()
      const afterSwitch = vi.fn()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage(), afterSwitch })
      const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      expect(afterSwitch).not.toHaveBeenCalled()
      expect(profiles.leavingPage()).toBe(false)
      // Picking the gateway already open changes nothing.
      await profiles.select(alpha.id)
      expect(afterSwitch).not.toHaveBeenCalled()
      await profiles.select(beta.id)
      expect(afterSwitch).toHaveBeenCalledTimes(1)
      // Until the page starts again it stays the old gateway's, and shows nothing of the app.
      expect(profiles.leavingPage()).toBe(true)
    })

    it("says on the new page why it moved, once, when the gateway in use was removed", async () => {
      const { bridge } = bridgeFixture()
      const storage = new MemoryStorage()
      const profiles = createNativeGatewayProfiles({ bridge, storage, afterSwitch: vi.fn() })
      const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      await profiles.pair("http://127.0.0.1:7780", "beta")
      await profiles.remove(alpha.id)
      // The page starts again.
      const restarted = createNativeGatewayProfiles({ bridge, storage, afterSwitch: vi.fn() })
      expect(restarted.snapshot().notice).toBe("Switched to beta because alpha was removed.")
      // Said once: the next start does not repeat it.
      expect(createNativeGatewayProfiles({ bridge, storage }).snapshot().notice).toBeUndefined()
    })

    it("stops the old page reaching any gateway, and shows the switch, before the record is on disk", async () => {
      const { bridge, requests } = bridgeFixture()
      let hold: Promise<void> | undefined
      const gate = deferred<void>()
      const profiles = createNativeGatewayProfiles({
        bridge,
        storage: new MemoryStorage(),
        durable: async () => { await hold },
        afterSwitch: vi.fn(),
      })
      await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      const seen: boolean[] = []
      profiles.subscribe(() => seen.push(profiles.leavingPage()))
      hold = gate.promise
      const switching = profiles.select(beta.id)
      await vi.waitFor(() => expect(seen).toContain(true))
      requests.mockClear()
      await expect(profiles.transport.request("/api/sessions/alpha-session")).rejects.toBeInstanceOf(StaleGatewayGenerationError)
      const socket = profiles.transport.openSocket("/ws")
      expect(socket.readyState).toBe(3)
      expect(requests).not.toHaveBeenCalled()
      expect(bridge.stream).not.toHaveBeenCalledWith(expect.objectContaining({ action: "open", target: { origin: beta.origin } }), expect.anything())
      gate.resolve()
      await switching
    })

    it("leaves checking the new gateway to the page that starts on it", async () => {
      const { bridge, requests } = bridgeFixture()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage(), afterSwitch: vi.fn() })
      await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      requests.mockClear()
      await profiles.select(beta.id)
      expect(requests).not.toHaveBeenCalled()
      // Never marked as answering, so the app is not shown on it from this page.
      expect(profiles.snapshot()).toMatchObject({ activeId: beta.id, activeReachable: false })
    })

    it("keeps the page its own once a switch without a restart has finished", async () => {
      const { bridge } = bridgeFixture()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
      await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      await profiles.select(beta.id)
      expect(profiles.leavingPage()).toBe(false)
    })

    it("waits for a removal to delete the credential before asking", async () => {
      const { bridge } = bridgeFixture()
      const forgotten: string[] = []
      vi.mocked(bridge.forget).mockImplementation(async ({ target }) => {
        forgotten.push(target.origin)
        return { localRemoved: true, remoteRevoked: true }
      })
      const seen: string[][] = []
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage(), afterSwitch: () => seen.push([...forgotten]) })
      const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      await profiles.pair("http://127.0.0.1:7780", "beta")
      await profiles.remove(alpha.id)
      expect(seen).toEqual([[alpha.origin]])
    })

    it("waits for a removal still deleting another gateway's credential when a switch finishes first", async () => {
      const { bridge } = bridgeFixture()
      const gate = deferred<void>()
      vi.mocked(bridge.forget).mockImplementation(async () => {
        await gate.promise
        return { localRemoved: true, remoteRevoked: true }
      })
      const afterSwitch = vi.fn()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage(), afterSwitch })
      await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      const gamma = await profiles.pair("http://127.0.0.1:7781", "gamma")
      const removing = profiles.remove(gamma.id)
      await profiles.select(beta.id)
      expect(afterSwitch).not.toHaveBeenCalled()
      gate.resolve()
      await removing
      expect(afterSwitch).toHaveBeenCalledTimes(1)
    })

    it("asks once for quick successive switches, when the last has finished", async () => {
      const { bridge } = bridgeFixture()
      const afterSwitch = vi.fn()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage(), afterSwitch })
      await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      const gamma = await profiles.pair("http://127.0.0.1:7781", "gamma")
      await Promise.allSettled([profiles.select(beta.id), profiles.select(gamma.id)])
      expect(afterSwitch).toHaveBeenCalledTimes(1)
      expect(profiles.snapshot().activeId).toBe(gamma.id)
    })

    it("does not ask when a switch ends back on the page's own gateway", async () => {
      const { bridge } = bridgeFixture()
      const afterSwitch = vi.fn()
      const afterStay = vi.fn()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage(), afterSwitch, afterStay })
      const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      afterStay.mockClear()
      await Promise.allSettled([profiles.select(beta.id), profiles.select(alpha.id)])
      expect(profiles.snapshot().activeId).toBe(alpha.id)
      expect(afterSwitch).not.toHaveBeenCalled()
      expect(afterStay).toHaveBeenCalledTimes(1)
      await profiles.select(beta.id)
      expect(afterSwitch).toHaveBeenCalledTimes(1)
      expect(afterStay).toHaveBeenCalledTimes(1)
    })
  })

  describe("probe", () => {
    it("reports whether a paired gateway answers, changing nothing", async () => {
      const { bridge, requests } = bridgeFixture()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
      const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      const before = profiles.snapshot()
      expect(await profiles.probe(beta.id)).toBe("online")
      requests.mockRejectedValueOnce({ code: "transport-failed", message: "The gateway request failed" })
      expect(await profiles.probe(beta.id)).toBe("offline")
      requests.mockRejectedValueOnce({ code: "not-paired", message: "This gateway profile is not paired" })
      expect(await profiles.probe(beta.id)).toBe("unpaired")
      requests.mockResolvedValueOnce(response({ authRequired: true, authenticated: false }))
      expect(await profiles.probe(beta.id)).toBe("unpaired")
      expect(profiles.snapshot()).toBe(before)
      expect(profiles.snapshot().activeId).toBe(alpha.id)
    })

    it("sends one tokenless GET to the probed gateway's own origin and nothing to any other", async () => {
      const { bridge, requests } = bridgeFixture()
      const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
      await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
      const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
      requests.mockClear()
      await profiles.probe(beta.id)
      expect(requests).toHaveBeenCalledTimes(1)
      const input = requests.mock.calls[0][0]
      expect(input.target).toEqual({ origin: "http://127.0.0.1:7780" })
      expect(input).toMatchObject({ method: "GET", path: "/api/auth/state" })
      const names = (input.headers ?? []).map((header) => header.name.toLowerCase())
      expect(names).not.toContain("cookie")
      expect(names).not.toContain("authorization")
      expect(JSON.stringify(input)).not.toMatch(/auth=|token/i)
    })

    it("reads a gateway that never answers as offline after a short wait", async () => {
      vi.useFakeTimers()
      try {
        const { bridge, requests } = bridgeFixture()
        const profiles = createNativeGatewayProfiles({ bridge, storage: new MemoryStorage() })
        await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
        const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
        requests.mockImplementationOnce(() => new Promise(() => {}))
        let result: string | undefined
        void profiles.probe(beta.id).then((value) => { result = value })
        await vi.advanceTimersByTimeAsync(3900)
        expect(result).toBeUndefined()
        await vi.advanceTimersByTimeAsync(200)
        expect(result).toBe("offline")
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
