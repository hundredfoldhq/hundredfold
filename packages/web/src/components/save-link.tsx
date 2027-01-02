import { useState, type CSSProperties, type ReactNode } from "react"
import { isInstalledApp } from "@/lib/app-shell"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { dismissNotice, raiseNotice, type NoticeLevel } from "@/lib/notices"
import { canSaveFiles, saveGatewayFileReport, shellSavesFiles, type SaveOutcome, type SaveReport } from "@/lib/save-gateway-file"

const NOTES: Partial<Record<SaveOutcome, { title: string; level: NoticeLevel }>> = {
  retry: { title: "Tap again to save", level: "info" },
  unavailable: { title: "Saving isn't available here", level: "error" },
  failed: { title: "Couldn't save this file", level: "error" },
}

/** What an installed app's Save says back: the desktop shell says where the file went or why it did not, a phone's share sheet only when it did not hand the file over. */
function sayOutcome({ outcome, message }: SaveReport, file: GatewayFileRef): void {
  const note = NOTES[outcome]
  const title = message ?? note?.title
  if (!title) return
  // Said away from the button, so it names the file where the words do not.
  raiseNotice({ key: saveKey(file), level: note?.level ?? "success", title, ...(title.includes(file.name) ? {} : { description: file.name }) })
}

/** One notice per file: saving another leaves what was said about this one. */
const saveKey = (file: GatewayFileRef) => `save:${file.url}`

/** The button is busy until the save ends, and what was said about the last one is taken back as the next begins. */
function useSave() {
  const [saving, setSaving] = useState(false)
  const save = (file: GatewayFileRef) => {
    setSaving(true)
    dismissNotice(saveKey(file))
    const done = (report: SaveReport) => { setSaving(false); sayOutcome(report, file) }
    void saveGatewayFileReport(file).then(done, () => done({ outcome: "failed" }))
  }
  return { saving, save }
}

/** The files being saved from somewhere that has closed since. */
const underway = new Set<string>()

export const isSaving = (file: GatewayFileRef): boolean => underway.has(saveKey(file))

/** For a press whose button is gone before the save ends, as a menu's is: the wait is said, and a second press does nothing. */
export function saveWhileSaying(file: GatewayFileRef, { waiting, tooLarge }: { waiting: string; tooLarge: string }): void {
  const key = saveKey(file)
  if (underway.has(key)) return
  underway.add(key)
  raiseNotice({ key, level: "info", title: waiting, description: file.name, dismissAfterMs: 600_000 })
  const done = (report: SaveReport) => {
    underway.delete(key)
    dismissNotice(key)
    sayOutcome(report.tooLarge ? { ...report, message: tooLarge } : report, file)
  }
  void saveGatewayFileReport(file).then(done, () => done({ outcome: "failed" }))
}

/** The desktop shell's button says where the file goes; a phone's or a home-screen app's keeps the caller's label. */
function saveWords(file: GatewayFileRef, label: string): { aria: string; title?: string } {
  return shellSavesFiles() ? { aria: `Save ${file.name} to Downloads`, title: "Save to Downloads" } : { aria: label }
}

/**
 * An explicit download control. In a browser tab it is a plain download link (same-origin `download`, which saves in
 * place and never navigates). In an installed app (a home-screen PWA, the native shell) a download link has nowhere to
 * land and some of them leave the app, so it is a button that fetches the gateway file and hands it to the platform's
 * Save/Share (lib/save-gateway-file.ts), or nothing where the platform has none or `file` is not a gateway file. In
 * the desktop shell the button saves the file to the Downloads folder and says so; it never raises a share sheet.
 */
export function SaveLink({ href, file, label, downloadName, className, style, testId, children }: {
  /** What a browser's download link points at. */
  href: string
  /** The gateway file Save/Share fetches; null when `href` is not one. */
  file: GatewayFileRef | null
  label: string
  /** The name a browser's download link suggests; the file's own name when it is a gateway file. */
  downloadName?: string
  className?: string
  style?: CSSProperties
  testId?: string
  children: ReactNode
}) {
  const { saving, save } = useSave()
  if (!isInstalledApp()) {
    return (
      <a href={href} download={downloadName ?? file?.name ?? ""} aria-label={label} data-testid={testId} className={className} style={style}>
        {children}
      </a>
    )
  }
  if (!file || !canSaveFiles()) return null
  const { aria, title } = saveWords(file, label)
  return (
    <button
      type="button"
      aria-label={aria}
      title={title}
      data-testid={testId}
      disabled={saving}
      aria-busy={saving || undefined}
      onClick={() => save(file)}
      className={className}
      style={style}
    >
      {children}
    </button>
  )
}
