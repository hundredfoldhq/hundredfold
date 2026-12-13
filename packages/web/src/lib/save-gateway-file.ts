import { authFetch } from "@/lib/auth"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { canShareFiles, share } from "@/platform/sharing"
import { isNativeShell, prefersShareSheet } from "@/lib/app-shell"

export type SaveOutcome = "shared" | "saved" | "cancelled" | "unavailable" | "failed"

/**
 * Whether Save/Share can do anything here. A platform that shares files (an installed iOS app, a phone browser) can;
 * so can any browser that downloads a blob. The native shell refuses blob navigations and downloads, so it needs a
 * share sheet to exist.
 */
export function canSaveFiles(): boolean {
  if (typeof document === "undefined") return false
  return !isNativeShell() || canShareFiles([new File([], "probe", { type: "text/plain" })])
}

/** `blob` as a File, with the viewer's name and the bytes' own type. */
export function fileFor(blob: Blob, file: GatewayFileRef): File {
  return new File([blob], file.name, { type: blob.type || "application/octet-stream" })
}

function downloadBlob(file: File): void {
  const href = URL.createObjectURL(file)
  const link = document.createElement("a")
  link.href = href
  link.download = file.name
  link.rel = "noopener"
  link.style.display = "none"
  document.body.appendChild(link)
  // A download attribute on a blob link saves it where it is: no navigation, no window.
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 10_000)
}

/**
 * Save or share a gateway file without ever navigating or opening a window: where the platform can share files
 * (an installed iOS app, the native shell) the File goes to its share sheet; elsewhere a blob download. `bytes` is the
 * file when the caller already holds it (the share sheet must be asked inside the tap that wanted it, which a fetch
 * first can outlast); otherwise it is fetched.
 */
export async function saveGatewayFile(file: GatewayFileRef, bytes?: Blob): Promise<SaveOutcome> {
  try {
    let blob = bytes
    if (!blob) {
      const res = await authFetch(file.url)
      if (!res.ok) return "failed"
      blob = await res.blob()
    }
    const asFile = fileFor(blob, file)
    if (prefersShareSheet() && canShareFiles([asFile])) {
      const result = await share({ title: file.name, files: [asFile] })
      if (result.status === "performed") return "shared"
      if (result.status === "cancelled") return "cancelled"
      // A refused share (activation lapsed during the fetch) falls through to a download, where one can happen.
    }
    if (isNativeShell()) return "unavailable"
    downloadBlob(asFile)
    return "saved"
  } catch {
    return "failed"
  }
}
