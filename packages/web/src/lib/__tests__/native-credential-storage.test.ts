import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"
import { NO_KEYRING_NOTICE, credentialStorageNotice, resetCredentialStorageNotice } from "../native-credential-storage"

function bridge(platform: HundredfoldNativeBridge["platform"], status?: HundredfoldNativeBridge["credentialStoreStatus"]) {
  window.__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", platform, credentialStoreStatus: status } as HundredfoldNativeBridge
}

describe("the credential storage notice", () => {
  beforeEach(() => resetCredentialStorageNotice())
  afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__ })

  it("says there is no keyring when a Linux shell holds pairings in memory only", async () => {
    bridge("linux", async () => ({ persistent: false }))
    expect(await credentialStorageNotice()).toBe(NO_KEYRING_NOTICE)
    expect(NO_KEYRING_NOTICE).toBe("This system has no keyring; you will pair again after a restart.")
  })

  it("says nothing when the pairing is kept", async () => {
    bridge("linux", async () => ({ persistent: true }))
    expect(await credentialStorageNotice()).toBeUndefined()
  })

  it("asks the shell once and gives every pairing surface the same answer", async () => {
    const status = vi.fn(async () => ({ persistent: false }))
    bridge("linux", status)
    await Promise.all([credentialStorageNotice(), credentialStorageNotice()])
    await credentialStorageNotice()
    expect(status).toHaveBeenCalledTimes(1)
  })

  it("says nothing outside Linux, where the in-memory store is not a choice the system made", async () => {
    const status = vi.fn(async () => ({ persistent: false }))
    for (const platform of ["windows", "macos", "android", "ios"] as const) {
      resetCredentialStorageNotice()
      bridge(platform, status)
      expect(await credentialStorageNotice()).toBeUndefined()
    }
    expect(status).not.toHaveBeenCalled()
  })

  it("says nothing on a shell that cannot answer, and nothing in a browser", async () => {
    bridge("linux", undefined)
    expect(await credentialStorageNotice()).toBeUndefined()
    delete window.__HUNDREDFOLD_NATIVE__
    expect(await credentialStorageNotice()).toBeUndefined()
  })

  it("does not remember a failed answer", async () => {
    const status = vi.fn<NonNullable<HundredfoldNativeBridge["credentialStoreStatus"]>>()
    status.mockRejectedValueOnce({ code: "denied" }).mockResolvedValueOnce({ persistent: false })
    bridge("linux", status)
    expect(await credentialStorageNotice()).toBeUndefined()
    expect(await credentialStorageNotice()).toBe(NO_KEYRING_NOTICE)
  })
})
