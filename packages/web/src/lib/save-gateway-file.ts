import { authFetch } from "@/lib/auth"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { canShareFiles, share } from "@/platform/sharing"
import { isInstalledApp, prefersShareSheet } from "@/lib/app-shell"

/** `retry`: an installed app's share sheet refused the first ask with `NotAllowedError` (the tap's activation lapsed during the fetch); the bytes are held for one more tap. */
export type SaveOutcome = "shared" | "saved" | "cancelled" | "retry" | "unavailable" | "failed"

/**
 * Whether Save/Share can do anything here. A platform that shares files (an installed iOS app, a phone browser) can;
 * so can any browser tab that downloads a blob. An installed app (the native shell, a home-screen PWA) has no tab to
 * download into and some of them leave the app on a download link, so it needs a share sheet to exist.
 */
export function canSaveFiles(): boolean {
  if (typeof document === "undefined") return false
  return !isInstalledApp() || canShareFiles([new File([], "probe", { type: "text/plain" })])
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

/** The bytes of the last file a share sheet refused, so the next tap on the same file asks the sheet at once. */
let held: { url: string; blob: Blob } | null = null

/** The file's bytes: the caller's, else the ones held from a refused share, else a fetch; null when the gateway refuses. */
async function bytesOf(file: GatewayFileRef, bytes: Blob | undefined): Promise<Blob | null> {
  if (bytes) return bytes
  if (held?.url === file.url) return held.blob
  const res = await authFetch(file.url)
  return res.ok ? res.blob() : null
}

/**
 * What the share sheet did with `asFile`, or null when a download should be tried instead.
 * An installed app has no download that stays in it, so there a refusal is either asked once more or reported:
 * `denied` (the tap's activation lapsed during the fetch) keeps the bytes and asks again on the next tap, once;
 * any other refusal (`failed`, `unsupported`) is a failed Save, not a prompt to tap again.
 */
async function shareOutcome(asFile: File, url: string): Promise<SaveOutcome | null> {
  if (!prefersShareSheet() || !canShareFiles([asFile])) return null
  const retried = held?.url === url
  const result = await share({ title: asFile.name, files: [asFile] })
  if (result.status === "performed") { held = null; return "shared" }
  if (result.status === "cancelled") { held = null; return "cancelled" }
  if (!isInstalledApp()) { held = null; return null }
  if (result.status === "denied" && !retried) {
    held = { url, blob: asFile }
    return "retry"
  }
  held = null
  return "failed"
}

/**
 * Save or share a gateway file without ever navigating or opening a window: where the platform can share files
 * (an installed iOS app, the native shell) the File goes to its share sheet; elsewhere a blob download. `bytes` is the
 * file when the caller already holds it (the share sheet must be asked inside the tap that wanted it, which a fetch
 * first can outlast); otherwise it is fetched, and kept for the next tap if the share sheet refused this one.
 */
export async function saveGatewayFile(file: GatewayFileRef, bytes?: Blob): Promise<SaveOutcome> {
  try {
    const blob = await bytesOf(file, bytes)
    if (!blob) return "failed"
    const asFile = fileFor(blob, file)
    const outcome = await shareOutcome(asFile, file.url)
    if (outcome) return outcome
    if (isInstalledApp()) return "unavailable"
    downloadBlob(asFile)
    return "saved"
  } catch {
    return "failed"
  }
}
