import { authFetch } from "@/lib/auth"

/** A refused or failed Todo detach / re-attach. A 409 carries the gateway's `code` and its own text. */
export class TodoDetachError extends Error {
  readonly status: number
  readonly code: string | null
  /** `STOP_CHOICE_REQUIRED`: the session's effective status. */
  readonly sessionStatus: string | null
  constructor(status: number, message: string, code: string | null = null, sessionStatus: string | null = null) {
    super(message)
    this.name = "TodoDetachError"
    this.status = status
    this.code = code
    this.sessionStatus = sessionStatus
  }
}

export interface TodoDetachResult {
  workItemId: string
  sessionId: string
  detached: true
  alreadyDetached: boolean
  stopRequested: boolean
  stopped: boolean
  stopError?: string
  withdrawnQueueItems: number
}

export interface TodoReattachResult {
  workItemId: string
  sessionId: string
  reattached: true
  alreadyAttached: boolean
  employeeSession: boolean
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await authFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  if (!res.ok) {
    let message = `API error: ${res.status}`
    let code: string | null = null
    let status: string | null = null
    try {
      const data = await res.json()
      if (data?.error) message = String(data.error)
      if (typeof data?.code === "string") code = data.code
      if (typeof data?.status === "string") status = data.status
    } catch { /* not JSON: the HTTP status stays the discriminator */ }
    throw new TodoDetachError(res.status, message, code, status)
  }
  return res.json() as Promise<T>
}

const e = encodeURIComponent

/** `stop` is sent only once the operator has chosen. Left out, the gateway answers 409 STOP_CHOICE_REQUIRED for a session
 *  that is still doing something the client cannot see (an interrupted one awaiting a restart resume); an explicit
 *  `stop: false` would detach it without asking. */
export function detachTodoSession(todoId: string, sessionId: string, stop?: boolean): Promise<TodoDetachResult> {
  return post(`/api/work-items/${e(todoId)}/sessions/${e(sessionId)}/detach`, stop === undefined ? {} : { stop })
}

export function reattachTodoSession(todoId: string, sessionId: string): Promise<TodoReattachResult> {
  return post(`/api/work-items/${e(todoId)}/sessions/${e(sessionId)}/reattach`, {})
}
