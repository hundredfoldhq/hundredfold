/**
 * The loader for an app's browser half, and the import rewrite it uses.
 *
 * A browser half is ESM that writes `import ... from '@hundredfold/app'`, `'react'` and `'react/jsx-runtime'`. None of
 * those resolve from a blob, so each specifier is rewritten to a shim module that reads the dashboard's own instance off
 * `globalThis`: one React, one SDK. An app's `@hundredfold/app` shim is its own, built over the same SDK with the names
 * that depend on the app (`shared`, `openTab`) bound to it. Which specifiers a page may import is the gateway's to check,
 * against the build's metafile: a scan of the text here would read an import out of a string and refuse a valid app.
 * Anything it let through fails at the import with the browser's own message.
 *
 * SECURITY: this is error isolation, not a capability boundary. A loaded app runs in the dashboard's realm with the
 * dashboard's authority; the operator installed it.
 *
 * The browser half is fetched the first time an app is opened and never before (FR-037), and again only when its
 * `build` changes.
 */
import { authFetch } from '@/lib/auth'
import { appImportMap, evaluate, type AppModule } from './rewrite'
import { isAppId } from './types'

export class AppLoadError extends Error {
  constructor(message: string, readonly kind: 'fetch' | 'import' | 'refused' = 'import') {
    super(message)
    this.name = 'AppLoadError'
  }
}

export type { AppModule }
export { APP_SDK_SPECIFIER, codeOnly, importSpecifierRe, rewriteSpecifiers } from './rewrite'

/** App id to the specifier map its source is rewritten with. Built once per app and tab, and never revoked: every build
 *  of the app, and the data it made, points at these URLs for as long as the tab lives. */
const maps = new Map<string, Record<string, string>>()
let appNamespace: Record<string, unknown> | null = null

async function importMapFor(appId: string): Promise<Record<string, string>> {
  const kept = maps.get(appId)
  if (kept) return kept

  // Dynamic: the barrel re-exports every UI primitive, the whole floating layer with them, and stays off first paint.
  const sdk = await import('@hundredfold/app')
  appNamespace ??= { ...(sdk as Record<string, unknown>) }
  const map = appImportMap(appId, sdk.appSdkFor(appId, appNamespace))
  maps.set(appId, map)
  return map
}

/** The address the browser half is fetched from. The `build` makes it cacheable and a new build a new address. */
export function clientUrl(appId: string, build: string | undefined): string {
  return `/api/apps/${encodeURIComponent(appId)}/client.js${build ? `?build=${encodeURIComponent(build)}` : ''}`
}

/** The text of one build of an app's browser half. */
export async function fetchAppSource(appId: string, build: string | undefined): Promise<string> {
  if (!isAppId(appId)) throw new AppLoadError(`"${appId}" is not an app id`, 'refused')
  const response = await authFetch(clientUrl(appId, build))
  if (!response.ok) throw new AppLoadError(`the gateway answered ${response.status} for the page of ${appId}`, 'fetch')
  return response.text()
}

/** Fetches and evaluates one build of an app's browser half. Prefer `loadAppModule`, which keeps the result. */
export async function importAppModule(appId: string, build: string | undefined): Promise<AppModule> {
  const source = await fetchAppSource(appId, build)
  const map = await importMapFor(appId)
  try {
    return await evaluate(source, map)
  } catch (error) {
    throw new AppLoadError(`${appId} failed to load: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** `<appId>@<build>` to its module: one fetch per build, shared by the panel and the full view. */
const modules = new Map<string, Promise<AppModule>>()

/** An app's browser half at `build`, fetched on first ask. A failed load is not kept, so opening again tries again. */
export function loadAppModule(appId: string, build: string | undefined): Promise<AppModule> {
  const key = `${appId}@${build ?? ''}`
  const kept = modules.get(key)
  if (kept) return kept

  // An older build of the same app is not coming back.
  for (const stale of [...modules.keys()]) if (stale.startsWith(`${appId}@`)) modules.delete(stale)

  const loading = importAppModule(appId, build)
  modules.set(key, loading)
  loading.catch(() => {
    if (modules.get(key) === loading) modules.delete(key)
  })
  return loading
}

/** Whether a build of the app is loaded or loading. A test's way to see that nothing was fetched. */
export function appModuleRequested(appId: string): boolean {
  return [...modules.keys()].some((key) => key.startsWith(`${appId}@`))
}

/** Test-only: forget every module and shim. */
export function clearAppModules(): void {
  modules.clear()
  maps.clear()
  appNamespace = null
}
