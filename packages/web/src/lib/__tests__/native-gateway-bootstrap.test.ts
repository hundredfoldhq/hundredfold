import { afterEach, describe, expect, it, vi } from "vitest"
import { restoreNativeGatewayState } from "../native-gateway-bootstrap"
import { nativeGatewayProfileId, persistNativeGatewayProfiles, serializeNativeGatewayProfiles } from "../native-gateway-profile-storage"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"

const TABS = "hundredfold-chat-tabs"
const OWNER = "hundredfold.native.gateway-layout-owner"
const ALPHA = { id: nativeGatewayProfileId("http://127.0.0.1:7779"), origin: "http://127.0.0.1:7779", name: "Alpha", deviceId: "device-a" }
const BETA = { id: nativeGatewayProfileId("http://127.0.0.1:7780"), origin: "http://127.0.0.1:7780", name: "Beta", deviceId: "device-b" }

function installBridge(shellRecord: string): void {
  const bridge = {
    readWorkspaceState: vi.fn(async () => shellRecord),
    writeWorkspaceState: vi.fn(async () => {}),
  } as unknown as HundredfoldNativeBridge
  ;(window as unknown as { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }).__HUNDREDFOLD_NATIVE__ = bridge
}

afterEach(() => {
  delete (window as unknown as { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }).__HUNDREDFOLD_NATIVE__
  localStorage.clear()
})

describe("native startup", () => {
  it("puts away live layout the shell's newer record says belongs to the gateway that was left", async () => {
    // The app was killed after the shell saved a switch to beta, before the page's storage caught up:
    // the page still holds alpha as active and alpha's tabs as live.
    persistNativeGatewayProfiles(localStorage, { revision: 1, activeId: ALPHA.id, profiles: [ALPHA, BETA] })
    localStorage.setItem(TABS, '["alpha-session"]')
    localStorage.setItem(OWNER, ALPHA.id)
    installBridge(serializeNativeGatewayProfiles({ revision: 2, activeId: BETA.id, profiles: [ALPHA, BETA] }))

    await restoreNativeGatewayState()

    expect(localStorage.getItem(TABS)).toBeNull()
    expect(localStorage.getItem(OWNER)).toBe(BETA.id)
    expect(JSON.parse(localStorage.getItem(`hundredfold.native.gateway-layout:${ALPHA.id}`)!)[TABS]).toBe('["alpha-session"]')
  })
})
