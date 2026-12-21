import { useEffect, useState, type CSSProperties, type ReactNode } from "react"
import { isDesktopShell, isInstalledApp } from "@/lib/app-shell"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { canSaveFiles, saveGatewayFileReport, type SaveOutcome, type SaveReport } from "@/lib/save-gateway-file"

const NOTES: Partial<Record<SaveOutcome, string>> = {
  retry: "Tap again to save",
  unavailable: "Saving isn't available here",
  failed: "Couldn't save this file",
}

/** What an installed app's Save says back, for a moment: the desktop shell says where the file went or why it did not, a phone's share sheet only when it did not hand the file over. */
function useSaveNote() {
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!note) return
    const timer = window.setTimeout(() => setNote(null), 3000)
    return () => window.clearTimeout(timer)
  }, [note])
  return { note, report: ({ outcome, message }: SaveReport) => setNote(message ?? NOTES[outcome] ?? null) }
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
  const { note, report } = useSaveNote()
  if (!isInstalledApp()) {
    return (
      <a href={href} download={downloadName ?? file?.name ?? ""} aria-label={label} data-testid={testId} className={className} style={style}>
        {children}
      </a>
    )
  }
  if (!file || !canSaveFiles()) return null
  const toDownloads = isDesktopShell()
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={toDownloads ? `Save ${file.name} to Downloads` : label}
        title={toDownloads ? "Save to Downloads" : undefined}
        data-testid={testId}
        onClick={() => void saveGatewayFileReport(file).then(report)}
        className={className}
        style={style}
      >
        {children}
      </button>
      {note && (
        <span role="status" data-testid="save-link-note" className="pointer-events-none absolute right-0 top-full z-10 mt-1 whitespace-nowrap rounded-[var(--radius-md)] bg-[var(--material-thick-opaque)] px-2 py-1 text-[12px] text-[var(--text-primary)] shadow-[var(--shadow-overlay)]">
          {note}
        </span>
      )}
    </span>
  )
}
