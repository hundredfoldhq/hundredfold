import type { OperationResult } from "./contracts"
import { getPlatform } from "./platform"

/** Whether this platform can hand `files` to its share sheet (an installed iOS app, a phone browser), as a real file. */
export function canShareFiles(files: readonly File[]): boolean {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function" || typeof navigator.share !== "function") return false
  try {
    return navigator.canShare({ files: [...files] })
  } catch {
    return false
  }
}

export function share(content: { title?: string; text?: string; url?: string; files?: readonly File[] }): Promise<OperationResult> {
  return getPlatform().perform({ kind: "sharing.share", ...content })
}

export function copyText(text: string): Promise<OperationResult> {
  return getPlatform().perform({ kind: "clipboard.copy", text })
}

export function openExternal(url: string): Promise<OperationResult> {
  return getPlatform().perform({ kind: "navigation.open-external", url })
}
