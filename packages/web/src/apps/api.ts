import { authFetch } from '@/lib/auth'
import type { AppRow, AppSettings } from './types'

/** A refusal, as the gateway words it, with the key a settings refusal names. */
export class AppsApiError extends Error {
  constructor(message: string, readonly status: number, readonly key?: string) {
    super(message)
    this.name = 'AppsApiError'
  }
}

async function refusal(response: Response): Promise<AppsApiError> {
  const body = (await response.json().catch(() => null)) as { error?: unknown; key?: unknown } | null
  const error = body?.error
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message
  return new AppsApiError(typeof message === 'string' && message ? message : `the gateway answered ${response.status}`, response.status, typeof body?.key === 'string' ? body.key : undefined)
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(path, init)
  if (!response.ok) throw await refusal(response)
  return (await response.json()) as T
}

async function send(path: string, method: string, body?: unknown): Promise<Response> {
  const response = await authFetch(path, {
    method,
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  if (!response.ok) throw await refusal(response)
  return response
}

const base = (id: string) => `/api/apps/${encodeURIComponent(id)}`

export const appsApi = {
  list: () => json<AppRow[]>('/api/apps'),
  setEnabled: async (id: string, enabled: boolean) => (await send(`${base(id)}/enabled`, 'POST', { enabled })).json() as Promise<AppRow>,
  settings: (id: string) => json<AppSettings>(`${base(id)}/settings`),
  saveSettings: async (id: string, values: Record<string, unknown>) => (await send(`${base(id)}/settings`, 'PUT', { values })).json() as Promise<AppSettings>,
  deleteData: async (id: string) => void (await send(`${base(id)}/data`, 'DELETE')),
  reveal: async (id: string) => void (await send(`${base(id)}/reveal`, 'POST')),
}
