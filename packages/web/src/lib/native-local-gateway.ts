import type { HundredfoldNativeBridge, NativeLocalGatewayState } from "@/platform/native-bridge"
import type { NativeGatewayProfile } from "./native-gateway-profile-storage"
import { nativeErrorMessage } from "./native-error"

/**
 * Whether the shell could start this gateway: a desktop shell that knows how, and an address on this
 * computer (plain HTTP on loopback). The shell checks again, and also that an install here is this pairing's.
 */
export function canStartLocally(bridge: HundredfoldNativeBridge, origin: string): boolean {
  if (!bridge.localGateway) return false
  const { protocol, hostname } = new URL(origin)
  return protocol === "http:" && (hostname === "localhost" || hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(hostname))
}

/** What became of a gateway on this computer that did not answer. */
export interface LocalGatewayRevival {
  /** Something now answers on its port, so it is worth asking again. */
  answers: boolean
  /** Why it was not started, in words for the person. */
  reason?: string
}

function outcome(result: NativeLocalGatewayState): LocalGatewayRevival {
  if (result.state === "running" || result.state === "started") return { answers: true }
  return { answers: false, reason: result.state === "unavailable" || result.state === "failed" ? result.reason : undefined }
}

/**
 * Starts the gateway behind `profile` if it is on this computer and not running. One attempt: the shell
 * bounds its own waiting, and another try is the person's to ask for.
 */
export async function reviveLocalGateway(
  bridge: HundredfoldNativeBridge,
  profile: NativeGatewayProfile,
  onStarting: () => void,
): Promise<LocalGatewayRevival> {
  if (!canStartLocally(bridge, profile.origin)) return { answers: false }
  const input = { target: { origin: profile.origin }, deviceId: profile.deviceId }
  try {
    const found = await bridge.localGateway!.check(input)
    if (found.state !== "stopped") return outcome(found)
    onStarting()
    return outcome(await bridge.localGateway!.start(input))
  } catch (error) {
    return { answers: false, reason: nativeErrorMessage(error, "The gateway could not be started") }
  }
}
