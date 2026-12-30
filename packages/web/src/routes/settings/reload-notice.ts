import { raiseNotice, type NoticeLevel } from "@/lib/notices"

/** Longer than a notice usually stays when something went wrong: it lists each connector that failed and why. */
const ERRORS_READ_MS = 15_000

interface Reload {
  stopped: string[]
  started: string[]
  errors: string[]
}

function levelOf({ stopped, started, errors }: Reload): NoticeLevel {
  if (errors.length) return stopped.length || started.length ? "warning" : "error"
  return stopped.length || started.length ? "success" : "info"
}

function titleOf({ stopped, started, errors }: Reload): string {
  if (errors.length) return "Connector reload reported errors"
  return stopped.length || started.length ? "Connectors reloaded" : "No connector instances to reload"
}

export function announceReload(result: Reload): void {
  const { stopped, started, errors } = result
  const lines = [
    stopped.length ? `Stopped: ${stopped.join(", ")}` : "",
    started.length ? `Started: ${started.join(", ")}` : "",
    errors.length ? `Errors: ${errors.join(", ")}` : "",
  ].filter(Boolean)
  raiseNotice({
    level: levelOf(result),
    title: titleOf(result),
    ...(lines.length ? { description: lines.join("\n") } : {}),
    ...(errors.length ? { dismissAfterMs: ERRORS_READ_MS } : {}),
  })
}
