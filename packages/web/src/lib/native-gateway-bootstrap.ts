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

let manager: NativeGatewayProfiles | undefined

function createManager(): NativeGatewayProfiles | undefined {
  const bridge = nativeBridge()
  if (!bridge || typeof localStorage === "undefined") return undefined
  return createNativeGatewayProfiles({
    bridge,
    storage: localStorage,
    durable: bridge.writeWorkspaceState ? (document) => bridge.writeWorkspaceState!({ document }) : undefined,
    // Nothing of the gateway being left stays readable: its queries are dropped and its layout is
    // stashed under its own key, and the gateway being opened gets its own layout back.
    beforeCommit: async ({ from, to }) => {
      await queryClient.cancelQueries()
      queryClient.clear()
      switchProfileBoundStorage(localStorage, from, to)
    },
    forgetProfile: (id) => forgetProfileBoundStorage(localStorage, id),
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
  // The record just read may name a gateway the live layout was never handed over to.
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
