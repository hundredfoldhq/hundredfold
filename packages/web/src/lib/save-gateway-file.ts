import { authFetch } from "@/lib/auth"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { canShareFiles, share } from "@/platform/sharing"
import { downloadsBridge, isInstalledApp, prefersShareSheet } from "@/lib/app-shell"
import { gatewayTransport } from "@/lib/gateway-transport"

/** `retry`: an installed app's share sheet refused the first ask with `NotAllowedError` (the tap's activation lapsed during the fetch); the bytes are held for one more tap. */
export type SaveOutcome = "shared" | "saved" | "cancelled" | "retry" | "unavailable" | "failed"

/**
 * What a Save did, for the person: the outcome, and a sentence to say when there is one worth saying (the desktop
 * shell names the file and the folder it saved to, or why it could not; a share sheet says nothing of its own).
 */
export interface SaveReport {
  outcome: SaveOutcome
  message?: string
  /** It failed because of its size here, so a caller can say where it can be saved. */
  tooLarge?: true
}

/**
 * Whether Save/Share can do anything here. The desktop shell can when it has the Downloads command (it saves
 * without any share sheet); a platform that shares files (an installed iOS app, a phone browser) can; so can any
 * browser tab that downloads a blob. An installed app (a phone shell, a home-screen PWA) has no tab to download into
 * and some of them leave the app on a download link, so it needs a share sheet to exist.
 */
export function canSaveFiles(name = "probe", type = "text/plain"): boolean {
  if (typeof document === "undefined") return false
  // A desktop shell without the command (an older install) falls through to the installed-app rule: the share sheet.
  if (downloadsBridge()) return true
  // A share sheet takes some types of file and not others, so a caller with one it may refuse asks with that.
  return !isInstalledApp() || canShareFiles([new File([], name, { type })])
}

/** Whether Save in this app is handled by the shell, which fetches the file itself (so nothing needs to hold its bytes first). */
export function shellSavesFiles(): boolean {
  return downloadsBridge() !== undefined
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

/** How long bytes that can change are held for the second tap. */
const HELD_MS = 20_000

/** The bytes of the last file a share sheet refused, so the next tap on the same file asks the sheet at once. */
let held: { key: string; blob: Blob } | null = null
let forget: ReturnType<typeof setTimeout> | undefined

const heldKey = ({ url, version }: GatewayFileRef): string => (version === undefined ? url : `${url}\n${version}`)

function hold(file: GatewayFileRef, blob: Blob): void {
  clearTimeout(forget)
  held = { key: heldKey(file), blob }
  if (file.version !== undefined) forget = setTimeout(() => { held = null }, HELD_MS)
}

/** The file's bytes: the caller's, else the ones held from a refused share, else a fetch; null when the gateway refuses. */
async function bytesOf(file: GatewayFileRef, bytes: Blob | undefined): Promise<Blob | null> {
  if (bytes) return bytes
  if (held?.key === heldKey(file)) return held.blob
  const res = await authFetch(file.url)
  return res.ok ? res.blob() : null
}

/**
 * What the share sheet did with `asFile`, or null when a download should be tried instead.
 * An installed app has no download that stays in it, so there a refusal is either asked once more or reported:
 * `denied` (the tap's activation lapsed during the fetch) keeps the bytes and asks again on the next tap, once;
 * any other refusal (`failed`, `unsupported`) is a failed Save, not a prompt to tap again.
 */
async function shareOutcome(asFile: File, file: GatewayFileRef): Promise<SaveOutcome | null> {
  if (!prefersShareSheet() || !canShareFiles([asFile])) return null
  const retried = held?.key === heldKey(file)
  const result = await share({ title: asFile.name, files: [asFile] })
  if (result.status === "performed") { held = null; return "shared" }
  if (result.status === "cancelled") { held = null; return "cancelled" }
  if (!isInstalledApp()) { held = null; return null }
  if (result.status === "denied" && !retried) {
    hold(file, asFile)
    return "retry"
  }
  held = null
  return "failed"
}

const SHELL_FAILURES: Record<string, string> = {
  "downloads-unavailable": "Couldn't find your Downloads folder",
  "download-failed": "Couldn't write to your Downloads folder",
  "download-refused": "The gateway didn't serve this file",
  "redirect-denied": "The gateway didn't serve this file",
  "transport-failed": "The download was interrupted",
  "not-paired": "This workspace isn't paired any more: pair it again to save files",
}

function shellErrorCode(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : error
  return typeof code === "string" ? code : ""
}

/**
 * The desktop shell's Save: the shell fetches the file with its own credential and writes it to the Downloads folder
 * (no share sheet, no navigation, no window, and no size limit: nothing passes through the page). The page sends the
 * address and the name only.
 */
async function saveToDownloads(bridge: NonNullable<ReturnType<typeof downloadsBridge>>, file: GatewayFileRef): Promise<SaveReport> {
  try {
    const saved = await bridge.saveToDownloads({ target: { origin: gatewayTransport().profile.origin }, path: file.url, fileName: file.name })
    return { outcome: "saved", message: `Saved ${saved.fileName} to Downloads` }
  } catch (error) {
    return { outcome: "failed", message: SHELL_FAILURES[shellErrorCode(error)] ?? "Couldn't save this file" }
  }
}

/** A browser tab's or a phone's Save, from the bytes. */
async function shareOrDownload(file: GatewayFileRef, bytes: Blob | undefined): Promise<SaveOutcome> {
  const blob = await bytesOf(file, bytes)
  if (!blob) return "failed"
  const asFile = fileFor(blob, file)
  const outcome = await shareOutcome(asFile, file)
  if (outcome) return outcome
  if (isInstalledApp()) return "unavailable"
  downloadBlob(asFile)
  return "saved"
}

/**
 * Save or share a gateway file without ever navigating or opening a window. The desktop shell writes it to the
 * Downloads folder; where a phone or tablet app can share files the File goes to its share sheet; a browser tab
 * downloads a blob. `bytes` is the file when the caller already holds it (the share sheet must be asked inside the
 * tap that wanted it, which a fetch first can outlast); otherwise it is fetched, and kept for the next tap if the
 * share sheet refused this one. The desktop shell ignores `bytes`: it fetches the file itself.
 */
export async function saveGatewayFileReport(file: GatewayFileRef, bytes?: Blob): Promise<SaveReport> {
  const bridge = downloadsBridge()
  if (bridge) return saveToDownloads(bridge, file)
  try {
    return { outcome: await shareOrDownload(file, bytes) }
  } catch (error) {
    // A phone's shell fetches an answer only up to a size, which is worth saying: trying again will not help.
    if (shellErrorCode(error) === "response-too-large") return { outcome: "failed", message: "This is too large to save here", tooLarge: true }
    return { outcome: "failed" }
  }
}

/** `saveGatewayFileReport`, as just its outcome. */
export async function saveGatewayFile(file: GatewayFileRef, bytes?: Blob): Promise<SaveOutcome> {
  return (await saveGatewayFileReport(file, bytes)).outcome
}
