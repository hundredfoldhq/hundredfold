import { describe, expect, it, vi } from "vitest"
import type { NativeLocalGateway, NativeLocalGatewayState } from "@/platform/native-bridge"
import { createNativeGatewayProfiles, type NativeGatewayStatus } from "../native-gateway-profiles"
import { canStartLocally } from "../native-local-gateway"
import { MemoryStorage, bridgeFixture } from "./native-gateway-fixtures"

const refused = { code: "transport-failed", message: "The gateway request failed" }

/** A paired app opening again, on a desktop shell that answers `check` and `start` as given. */
async function reopened(origin: string, check: NativeLocalGatewayState, start: NativeLocalGatewayState = { state: "started" }) {
  const fixture = bridgeFixture()
  const storage = new MemoryStorage()
  const localGateway: NativeLocalGateway = { check: vi.fn(async () => check), start: vi.fn(async () => start) }
  const bridge = { ...fixture.bridge, localGateway }
  const profile = await createNativeGatewayProfiles({ bridge, storage }).pair(origin, "code", { activate: true })
  const profiles = createNativeGatewayProfiles({ bridge, storage })
  const statuses: NativeGatewayStatus[] = []
  profiles.subscribe(() => statuses.push(profiles.snapshot().status))
  return { ...fixture, bridge, localGateway, profiles, profile, statuses }
}

describe("starting the gateway on this computer", () => {
  it("is for plain HTTP on loopback, on a shell that can", () => {
    const { bridge } = bridgeFixture()
    const able = { ...bridge, localGateway: { check: vi.fn(), start: vi.fn() } }
    for (const origin of ["http://localhost:7779", "http://127.0.0.1:7779", "http://127.4.5.6:1", "http://[::1]:7779"]) {
      expect(canStartLocally(able, origin), origin).toBe(true)
      expect(canStartLocally(bridge, origin), origin).toBe(false)
    }
    for (const origin of ["https://localhost:7779", "https://gateway.example.com", "http://127.example.com", "http://192.168.1.4:7779"]) {
      expect(canStartLocally(able, origin), origin).toBe(false)
    }
  })

  it("leaves a gateway that answers alone", async () => {
    const { profiles, localGateway } = await reopened("http://127.0.0.1:7779", { state: "stopped" })
    await profiles.verifyActive()
    expect(profiles.snapshot().status).toBe("ready")
    expect(localGateway.check).not.toHaveBeenCalled()
  })

  it("starts a stopped one for this pairing, says so while it does, then connects", async () => {
    const { profiles, requests, localGateway, profile, statuses } = await reopened("http://127.0.0.1:7779", { state: "stopped" })
    requests.mockRejectedValueOnce(refused)

    await profiles.verifyActive()

    expect(localGateway.start).toHaveBeenCalledExactlyOnceWith({ target: { origin: profile.origin }, deviceId: profile.deviceId })
    expect(statuses).toEqual(["checking", "starting", "ready"])
    expect(profiles.snapshot()).toMatchObject({ activeReachable: true, startError: undefined })
  })

  it("asks again without starting when the gateway turns out to be running", async () => {
    const { profiles, requests, localGateway } = await reopened("http://127.0.0.1:7779", { state: "running" })
    requests.mockRejectedValueOnce(refused)
    await profiles.verifyActive()
    expect(localGateway.start).not.toHaveBeenCalled()
    expect(profiles.snapshot().status).toBe("ready")
  })

  it.each([
    ["no install here", { state: "unavailable", reason: "Could not find Node.js" }, { state: "started" }],
    ["a failed start", { state: "stopped" }, { state: "failed", reason: "port in use" }],
  ] as const)("says why after %s, tries once, and tries again on retry", async (_, check, start) => {
    const { profiles, requests, localGateway } = await reopened("http://127.0.0.1:7779", check, start)
    requests.mockRejectedValue(refused)

    await profiles.verifyActive()

    const reason = check.state === "unavailable" ? check.reason : "port in use"
    expect(profiles.snapshot()).toMatchObject({ status: "unreachable", activeReachable: false, startError: reason, error: refused.message })
    expect(localGateway.check).toHaveBeenCalledTimes(1)
    expect(requests.mock.calls.filter(([input]) => input.path === "/api/auth/state")).toHaveLength(2)

    await profiles.retry()
    expect(localGateway.check).toHaveBeenCalledTimes(2)
  })

  it("says why when the shell itself refuses", async () => {
    const { profiles, requests, localGateway } = await reopened("http://127.0.0.1:7779", { state: "stopped" })
    requests.mockRejectedValueOnce(refused)
    vi.mocked(localGateway.start).mockRejectedValueOnce({ code: "denied", message: "This document cannot use the native gateway bridge" })
    await profiles.verifyActive()
    expect(profiles.snapshot()).toMatchObject({ status: "unreachable", startError: "This document cannot use the native gateway bridge" })
  })

  it("never tries for a remote gateway", async () => {
    const { profiles, requests, localGateway } = await reopened("https://gateway.example.com", { state: "stopped" })
    requests.mockRejectedValue(refused)
    await profiles.verifyActive()
    await expect(profiles.retry()).rejects.toBe(refused)
    expect(localGateway.check).not.toHaveBeenCalled()
    expect(localGateway.start).not.toHaveBeenCalled()
    expect(profiles.snapshot()).toMatchObject({ status: "unreachable", startError: undefined })
  })
})
