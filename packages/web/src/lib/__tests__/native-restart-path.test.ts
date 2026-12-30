/**
 * The native app starts a page again on the address a link named, on another paired gateway
 * (specs/023-app-links/design.md). That page's storage still holds the gateway just left until it is handed
 * over, so no route of the address may load before then. This boots main.tsx itself on a board address.
 */
import { afterEach, expect, it, vi } from "vitest"
import { bridgeFixture } from "./native-gateway-fixtures"
import { nativeGatewayProfileId, persistNativeGatewayProfiles, serializeNativeGatewayProfiles } from "../native-gateway-profile-storage"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"

const startup = vi.hoisted(() => ({ rendered: false }))
vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: () => { startup.rendered = true }, unmount: () => {} }),
}))

const TAB = "hundredfold-todos-tab-location"
const OWNER = "hundredfold.native.gateway-layout-owner"
const ALPHA = { id: nativeGatewayProfileId("https://alpha.example"), origin: "https://alpha.example", name: "Alpha", deviceId: "device-a" }
const BETA = { id: nativeGatewayProfileId("https://beta.example"), origin: "https://beta.example", name: "Beta", deviceId: "device-b" }
const LEFT_ON = JSON.stringify({ version: 1, board: "everything", search: "" })

afterEach(() => {
  delete (window as unknown as { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }).__HUNDREDFOLD_NATIVE__
  window.history.replaceState(null, "", "/")
  localStorage.clear()
})

it("loads a board address only once the storage is the incoming gateway's", async () => {
  persistNativeGatewayProfiles(localStorage, { revision: 1, activeId: BETA.id, profiles: [ALPHA, BETA] })
  localStorage.setItem(OWNER, ALPHA.id)
  localStorage.setItem(TAB, LEFT_ON)
  // Held back (for less than the startup waits for it), so that anything which does not wait for the handover runs ahead of it.
  let read!: () => void
  const record = new Promise<string>((resolve) => {
    read = () => resolve(serializeNativeGatewayProfiles({ revision: 1, activeId: BETA.id, profiles: [ALPHA, BETA] }))
  })
  const bridge = Object.assign(bridgeFixture().bridge, { readWorkspaceState: () => record, writeWorkspaceState: async () => {} })
  ;(window as unknown as { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }).__HUNDREDFOLD_NATIVE__ = bridge
  window.history.replaceState(null, "", "/todos/b/attention")
  document.body.innerHTML = '<div id="root"></div>'

  await import("@/main")
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(localStorage.getItem(TAB)).toBe(LEFT_ON)

  read()
  await vi.waitFor(() => expect(startup.rendered).toBe(true))
  await vi.waitFor(() => expect(window.location.pathname).toBe("/todos"))

  expect(localStorage.getItem(OWNER)).toBe(BETA.id)
  expect(JSON.parse(localStorage.getItem(TAB)!).board).toBe("attention")
  expect(JSON.parse(localStorage.getItem(`hundredfold.native.gateway-layout:${ALPHA.id}`)!)[TAB]).toBe(LEFT_ON)
}, 30_000)
