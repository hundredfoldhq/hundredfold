import { authFetch } from "@/lib/auth"

/** What archiving the sessions of the done top-level Todos did, or with `dryRun` would do. */
export interface ArchiveDoneSessionsResult {
  /** Done top-level Todos considered. */
  todos: number
  /** Sessions archived (or that would be). */
  sessions: number
  /** Busy sessions that will be archived once they finish. */
  deferred: number
}

export class ArchiveDoneError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = "ArchiveDoneError"
    this.status = status
  }
}

/** `POST /api/work-items/archive-done-sessions`: operator only, one board (`department`) or every board. */
export async function archiveDoneSessions(body: { department?: string; dryRun?: boolean }): Promise<ArchiveDoneSessionsResult> {
  const res = await authFetch("/api/work-items/archive-done-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let message = `API error: ${res.status}`
    try {
      const parsed = await res.json()
      if (parsed?.error) message = String(parsed.error)
    } catch { /* not JSON: the status says it */ }
    throw new ArchiveDoneError(res.status, message)
  }
  return res.json() as Promise<ArchiveDoneSessionsResult>
}
