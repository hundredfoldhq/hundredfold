import type { CSSProperties, ReactNode } from "react"
import { isInstalledApp } from "@/lib/app-shell"
import type { GatewayFileRef } from "@/lib/gateway-file"
import { canSaveFiles, saveGatewayFile } from "@/lib/save-gateway-file"

/**
 * An explicit download control. In a browser tab it is a plain download link (same-origin `download`, which saves in
 * place and never navigates). In an installed app (a home-screen PWA, the native shell) a download link has nowhere to
 * land and some of them leave the app, so it is a button that fetches the gateway file and hands it to the platform's
 * Save/Share (lib/save-gateway-file.ts), or nothing where the platform has none or `file` is not a gateway file.
 */
export function SaveLink({ href, file, label, className, style, testId, children }: {
  /** What a browser's download link points at. */
  href: string
  /** The gateway file Save/Share fetches; null when `href` is not one. */
  file: GatewayFileRef | null
  label: string
  className?: string
  style?: CSSProperties
  testId?: string
  children: ReactNode
}) {
  if (!isInstalledApp()) {
    return (
      <a href={href} download={file?.name ?? ""} aria-label={label} data-testid={testId} className={className} style={style}>
        {children}
      </a>
    )
  }
  if (!file || !canSaveFiles()) return null
  return (
    <button type="button" aria-label={label} data-testid={testId} onClick={() => void saveGatewayFile(file)} className={className} style={style}>
      {children}
    </button>
  )
}
