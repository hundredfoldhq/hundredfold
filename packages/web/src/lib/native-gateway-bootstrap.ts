import { installGatewayTransport } from "./gateway-transport"
import {
  createNativeGatewayProfiles,
  type NativeGatewayProfiles,
  type NativeGatewayProfilesSnapshot,
} from "./native-gateway-profiles"
import { queryClient } from "./query-client"
import { nativeBridge } from "@/platform/native-bridge"
import { restoreNativeGatewayRecord } from "./native-gateway-restore"
import { forgetProfileBoundStorage, reconcileProfileBoundStorage, switchProfileBoundStorage } from "./native-gateway-layout"
import { loadNativeGatewayProfiles } from "./native-gateway-profile-storage"
import { restartPage } from "./restart-page"
import { beginRestart, forgetLinkTarget } from "./native-link-target"

let manager: NativeGatewayProfiles | undefined

function createManager(): NativeGatewayProfiles | undefined {
  const bridge = nativeBridge()
  if (!bridge || typeof localStorage === "undefined") return undefined
  return createNativeGatewayProfiles({
    bridge,
    storage: localStorage,
    durable: bridge.writeWorkspaceState ? (document) => bridge.writeWorkspaceState!({ document }) : undefined,
    beforeCommit: async ({ from, to }) => {
      // Nothing more is asked of the gateway being left.
      await queryClient.cancelQueries()
      queryClient.clear()
      // A page with no gateway yet makes the one being paired its own: it does not start again, so the
      // live layout is handed over here, and marked as that gateway's for the next start to read.
      if (from === undefined) switchProfileBoundStorage(localStorage, undefined, to)
    },
    forgetProfile: (id) => forgetProfileBoundStorage(localStorage, id),
    // A switch starts the page again, at its root or on the page a link asked for, on the gateway now active: nothing the old one left in
    // memory (an app's code, a cached transcript, a socket) can run or show under the new one. The live
    // layout keys stay the old gateway's until then, so whatever the page writes on its way out is filed
    // under the right gateway, and startup hands them over (restoreNativeGatewayState).
    afterSwitch: (activeId) => restartPage(beginRestart(activeId)),
    // A link's page is for the switch it was asked with: one that ends here must not send a later one to it.
    afterStay: forgetLinkTarget,
  })
}

/**
 * Run once at startup, before the first read of the paired workspaces: the shell
 * keeps its own copy of the record, which is the only one that holds the last
 * selection when the app was killed before the WebView wrote its storage.
 */
export async function restoreNativeGatewayState(): Promise<void> {
  const bridge = nativeBridge()
  if (!bridge || typeof localStorage === "undefined") return
  await restoreNativeGatewayRecord(bridge, localStorage)
  // The record just read names the gateway to open. The live layout is still the last page's, marked with
  // its gateway: this is where it is put away and the active gateway's own is brought back.
  const { activeId, profiles } = loadNativeGatewayProfiles(localStorage)
  reconcileProfileBoundStorage(localStorage, activeId, profiles.map((profile) => profile.id))
}

export function nativeGatewayProfiles(): NativeGatewayProfiles | undefined {
  manager ??= createManager()
  return manager
}

export function installSavedNativeGateway(): string | undefined {
  const profiles = nativeGatewayProfiles()
  const active = profiles?.snapshot().profiles.find((profile) => profile.id === profiles.snapshot().activeId)
  if (!profiles || !active) return undefined
  installGatewayTransport(profiles.transport)
  return active.origin
}

/** Switches to a paired gateway from outside its own screens, which may run before any gateway was installed. */
export function selectNativeGatewayProfile(id: string): Promise<void> {
  const profiles = nativeGatewayProfiles()
  if (!profiles) return Promise.reject(new Error("The native gateway bridge is unavailable"))
  installGatewayTransport(profiles.transport)
  return profiles.select(id)
}

export function nativeGatewaySnapshot(): NativeGatewayProfilesSnapshot | undefined {
  return nativeGatewayProfiles()?.snapshot()
}

export async function pairNativeGatewayProfile(origin: string, code: string, activate = false) {
  const profiles = nativeGatewayProfiles()
  if (!profiles) throw new Error("The native gateway bridge is unavailable")
  // Activation emits synchronously. Install the stable managed transport first
  // so the provider remount cannot observe tauri://localhost in the gap.
  installGatewayTransport(profiles.transport)
  const profile = await profiles.pair(origin, code, { activate })
  return profile
}

export async function pairAndInstallNativeGateway(origin: string, code: string): Promise<string> {
  return (await pairNativeGatewayProfile(origin, code, true)).origin
}
