import { authFetch } from "@/lib/auth"

/** One child the session has stopped listening to. */
export interface SessionDetachment {
  childSessionId: string
  createdAt: string
  createdBy: string
  /** Wakes suppressed while the detachment was active. */
  suppressed: number
}

export interface ParentDetached {
  parentSessionId: string
  createdAt: string
}

/** The newest open detachment of this session from a Todo. */
export interface TodoDetachment {
  workItemId: string
  createdAt: string
  createdBy: string
}

export interface SessionDetachView {
  detachments: SessionDetachment[]
  parentDetached: ParentDetached | null
  todoDetachment: TodoDetachment | null
}

/** A refused or failed detach call. A 409 refusal carries the Todos that block it. */
export class DetachError extends Error {
  readonly status: number
  readonly blockingTodos: string[]
  constructor(status: number, message: string, blockingTodos: string[] = []) {
    super(message)
    this.name = "DetachError"
    this.status = status
    this.blockingTodos = blockingTodos
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(path, init)
  if (!res.ok) {
    let message = `API error: ${res.status}`
    let blocking: string[] = []
    try {
      const body = await res.json()
      if (body?.error) message = String(body.error)
      if (Array.isArray(body?.blockingTodos)) blocking = body.blockingTodos.map(String)
    } catch { /* not JSON: status stays the discriminator */ }
    throw new DetachError(res.status, message, blocking)
  }
  return res.json()
}

const id = encodeURIComponent

/** Detachment state off a session read; tolerates a gateway that predates the fields. */
export async function getSessionDetachView(sessionId: string): Promise<SessionDetachView> {
  const s = await call<Record<string, unknown>>(`/api/sessions/${id(sessionId)}?messages=0`)
  return {
    detachments: Array.isArray(s.detachments) ? (s.detachments as SessionDetachment[]) : [],
    parentDetached: (s.parentDetached as ParentDetached | null | undefined) ?? null,
    todoDetachment: (s.todoDetachment as TodoDetachment | null | undefined) ?? null,
  }
}

export function listSessionChildren(sessionId: string): Promise<Record<string, unknown>[]> {
  return call<Record<string, unknown>[]>(`/api/sessions/${id(sessionId)}/children`)
}

export function detachChild(sessionId: string, childSessionId?: string) {
  return call<{ detached: { childSessionId: string; createdAt: string }[] }>(`/api/sessions/${id(sessionId)}/detach`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(childSessionId ? { childSessionId } : {}),
  })
}

export function reattachChild(sessionId: string, childSessionId: string) {
  return call<Record<string, unknown>>(`/api/sessions/${id(sessionId)}/reattach`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ childSessionId }),
  })
}
