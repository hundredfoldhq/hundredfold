import { useEffect, useState } from "react"
import { nativeBridge } from "@/platform/native-bridge"

/** Said in the pairing UI when a pairing would not survive a restart. */
export const NO_KEYRING_NOTICE = "This system has no keyring; you will pair again after a restart."

let pending: Promise<string | undefined> | undefined

/**
 * The one thing the person needs to know about where their pairing is kept, or nothing.
 * Only Linux can be in this state by choice of the system: Windows and macOS always have a
 * credential store, and Android's in-memory store is not a surprise the pairing UI explains.
 * Asked of the shell once and remembered, so every pairing surface says the same thing.
 */
export function credentialStorageNotice(): Promise<string | undefined> {
  const bridge = nativeBridge()
  if (!bridge?.credentialStoreStatus || bridge.platform !== "linux") return Promise.resolve(undefined)
  pending ??= bridge.credentialStoreStatus().then(
    (status) => (status.persistent ? undefined : NO_KEYRING_NOTICE),
    // A failed answer is not an answer: say nothing, and ask again next time.
    () => { pending = undefined; return undefined },
  )
  return pending
}

export function useCredentialStorageNotice(): string | undefined {
  const [notice, setNotice] = useState<string>()
  useEffect(() => {
    let live = true
    void credentialStorageNotice().then((message) => { if (live) setNotice(message) })
    return () => { live = false }
  }, [])
  return notice
}

/** For tests: forget the remembered answer. */
export function resetCredentialStorageNotice(): void {
  pending = undefined
}
