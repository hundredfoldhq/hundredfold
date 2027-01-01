/** What the dashboard reads of the gateway's apps API (the developer contract, section 9). */
import { APP_ID_PATTERN } from '@hundredfold/gateway-events'

export type AppStatus = 'ok' | 'error' | 'disabled'

export type AppBackgroundState = null | {
  state: 'running' | 'stopped' | 'crashed' | 'given-up'
  restarts: number
  error?: string
}

export interface AppRow {
  id: string
  name: string
  version?: string
  enabled: boolean
  status: AppStatus
  error?: string
  warnings: string[]
  /** A hash of the browser half; it changes on every rebuild. */
  build?: string
  icon: { svg: boolean; name?: string }
  hasPage: boolean
  hasPanel: boolean
  commands: { id: string; title: string; keywords?: string[] }[]
  functions: { name: string; help?: string; input?: string }[]
  webhooks: { name: string; help?: string }[]
  background: AppBackgroundState
  hasSettings: boolean
}

export type SettingSpec =
  | { type: 'text' | 'url'; label: string; default?: string; help?: string }
  | { type: 'number'; label: string; default?: number; min?: number; max?: number; help?: string }
  | { type: 'boolean'; label: string; default?: boolean; help?: string }
  | { type: 'secret'; label: string; help?: string }

/** A secret's value in a settings response: whether it is set, never what it is. */
export type SecretState = { set: boolean; envRef?: string }

export interface AppSettings {
  schema: Record<string, SettingSpec>
  values: Record<string, unknown | SecretState>
}

/** One webhook's address. `url` holds its secret: show it masked, and keep it out of logs. */
export interface AppWebhook {
  name: string
  help?: string
  url: string
  createdAt: number
}

export interface WebhookCallSummary {
  id: string
  at: number
  method: string
  status: number
  durationMs: number
  error?: string
}

/** A kept call. Everything in it is what a stranger sent: draw it as text. */
export interface WebhookCall extends WebhookCallSummary {
  headers: Record<string, string>
  query: Record<string, string>
  body: string
  bodyTruncated: boolean
}

export { APP_ID_PATTERN }

export function isAppId(value: string): boolean {
  return APP_ID_PATTERN.test(value)
}

/** The address of an app's full view, with an optional path below it. */
export function appPath(appId: string, path = '/'): string {
  const below = path === '/' || path === '' ? '' : path.startsWith('/') ? path : `/${path}`
  return `/apps/${encodeURIComponent(appId)}${below}`
}
