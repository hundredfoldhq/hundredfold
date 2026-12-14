import { describe, expect, it } from "vitest"
import { createNativeGatewayProfiles } from "../native-gateway-profiles"
import { forgetProfileBoundStorage, switchProfileBoundStorage } from "../native-gateway-layout"
import { MemoryStorage, bridgeFixture } from "./native-gateway-fixtures"

const TABS = "hundredfold-chat-tabs"
const SPLIT = "hundredfold-chat-split-layout"
const NOTE_DRAFT = "hundredfold-note-draft-n1"

function seeded(): MemoryStorage {
  const storage = new MemoryStorage()
  storage.setItem(TABS, '["a-session"]')
  storage.setItem(SPLIT, '{"a":1}')
  storage.setItem(NOTE_DRAFT, "draft of a")
  storage.setItem("hundredfold-theme", "dark")
  return storage
}

describe("per-gateway layout storage", () => {
  it("moves the live layout into the outgoing gateway's stash and clears it for the next", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(TABS)).toBeNull()
    expect(storage.getItem(SPLIT)).toBeNull()
    expect(storage.getItem(NOTE_DRAFT)).toBeNull()
    // Not gateway state: it stays where it is.
    expect(storage.getItem("hundredfold-theme")).toBe("dark")
  })

  it("brings a gateway's own layout back when it is opened again", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    storage.setItem(TABS, '["b-session"]')
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBe('["a-session"]')
    expect(storage.getItem(SPLIT)).toBe('{"a":1}')
    expect(storage.getItem(NOTE_DRAFT)).toBe("draft of a")
    switchProfileBoundStorage(storage, "native:a", "native:b")
    expect(storage.getItem(TABS)).toBe('["b-session"]')
    expect(storage.getItem(SPLIT)).toBeNull()
  })

  it("drops live layout that belonged to no gateway instead of handing it to the next", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, undefined, "native:b")
    expect(storage.getItem(TABS)).toBeNull()
    expect(storage.getItem(NOTE_DRAFT)).toBeNull()
  })

  it("keeps the layout of a gateway that was left with nothing open empty on return", () => {
    const storage = new MemoryStorage()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    storage.setItem(TABS, '["b-session"]')
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("restores only profile-bound keys from a stash", () => {
    const storage = new MemoryStorage()
    storage.setItem("hundredfold.native.gateway-layout:native:b", JSON.stringify({ [TABS]: "[]", "hundredfold-theme": "evil", "hundredfold.native.gateway-profiles.v1": "{}" }))
    switchProfileBoundStorage(storage, undefined, "native:b")
    expect(storage.getItem(TABS)).toBe("[]")
    expect(storage.getItem("hundredfold-theme")).toBeNull()
    expect(storage.getItem("hundredfold.native.gateway-profiles.v1")).toBeNull()
  })

  it("survives a stash that is not a JSON object", () => {
    const storage = new MemoryStorage()
    storage.setItem("hundredfold.native.gateway-layout:native:b", "not json")
    expect(() => switchProfileBoundStorage(storage, undefined, "native:b")).not.toThrow()
    storage.setItem("hundredfold.native.gateway-layout:native:b", "[1]")
    expect(() => switchProfileBoundStorage(storage, undefined, "native:b")).not.toThrow()
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("forgetting a gateway deletes its stash", () => {
    const storage = seeded()
    switchProfileBoundStorage(storage, "native:a", "native:b")
    forgetProfileBoundStorage(storage, "native:a")
    switchProfileBoundStorage(storage, "native:b", "native:a")
    expect(storage.getItem(TABS)).toBeNull()
  })

  it("keeps clearing the live layout when the stash cannot be written", () => {
    const storage = seeded()
    storage.setItem = () => { throw new Error("quota") }
    expect(() => switchProfileBoundStorage(storage, "native:a", "native:b")).not.toThrow()
    expect(storage.getItem(TABS)).toBeNull()
  })
})

describe("per-gateway layout through the profile manager", () => {
  async function twoGateways(storage: Storage) {
    const { bridge } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({
      bridge,
      storage,
      beforeCommit: ({ from, to }) => switchProfileBoundStorage(storage, from, to),
      forgetProfile: (id) => forgetProfileBoundStorage(storage, id),
    })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    return { profiles, alpha, beta }
  }

  it("gives each gateway its own tabs and restores them on the way back", async () => {
    const storage = new MemoryStorage()
    const { profiles, alpha, beta } = await twoGateways(storage)
    storage.setItem(TABS, '["alpha-1","alpha-2"]')

    await profiles.select(beta.id)
    expect(storage.getItem(TABS)).toBeNull()
    storage.setItem(TABS, '["beta-1"]')

    await profiles.select(alpha.id)
    expect(storage.getItem(TABS)).toBe('["alpha-1","alpha-2"]')
    await profiles.select(beta.id)
    expect(storage.getItem(TABS)).toBe('["beta-1"]')
  })

  it("hands the layout back when the gateway being opened is removed mid-switch", async () => {
    const storage = new MemoryStorage()
    const { bridge } = bridgeFixture()
    const profiles = createNativeGatewayProfiles({
      bridge,
      storage,
      beforeCommit: async ({ from, to }) => {
        switchProfileBoundStorage(storage, from, to)
        // The removal lands while the change is being prepared.
        if (to?.endsWith(":7780")) await profiles.remove(to)
      },
      forgetProfile: (id) => forgetProfileBoundStorage(storage, id),
    })
    const alpha = await profiles.pair("http://127.0.0.1:7779", "alpha", { activate: true })
    const beta = await profiles.pair("http://127.0.0.1:7780", "beta")
    storage.setItem(TABS, '["alpha-1"]')
    await expect(profiles.select(beta.id)).rejects.toThrow()
    expect(profiles.snapshot().activeId).toBe(alpha.id)
    expect(storage.getItem(TABS)).toBe('["alpha-1"]')
    expect(storage.getItem(`hundredfold.native.gateway-layout:${beta.id}`)).toBeNull()
  })

  it("forgets what was held for a removed gateway", async () => {
    const storage = new MemoryStorage()
    const { profiles, alpha, beta } = await twoGateways(storage)
    await profiles.select(beta.id)
    storage.setItem(TABS, '["beta-1"]')
    await profiles.select(alpha.id)
    await profiles.remove(beta.id)
    expect(storage.getItem(`hundredfold.native.gateway-layout:${beta.id}`)).toBeNull()
  })
})
