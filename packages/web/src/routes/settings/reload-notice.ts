import { raiseNotice } from "@/lib/notices"

/** Longer than a notice usually stays: it can list several connectors and why each failed. */
const READ_MS = 15_000

export function announceReload({ stopped, started, errors }: { stopped: string[]; started: string[]; errors: string[] }): void {
  const lines = [
    stopped.length ? `Stopped: ${stopped.join(", ")}` : "",
    started.length ? `Started: ${started.join(", ")}` : "",
    errors.length ? `Errors: ${errors.join(", ")}` : "",
  ].filter(Boolean)
  const done = lines.length ? "Connectors reloaded" : "No connector instances to reload"
  raiseNotice({
    level: errors.length ? "error" : "info",
    title: errors.length ? "Connector reload reported errors" : done,
    description: lines.length ? lines.join("\n") : undefined,
    dismissAfterMs: READ_MS,
  })
}
