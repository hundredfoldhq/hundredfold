/**
 * The import rewrite shared by plugins and apps, and the loader for an app's browser half.
 *
 * A browser half is ESM that writes `import ... from '@hundredfold/app'`, `'react'` and `'react/jsx-runtime'`. None of
 * those resolve from a blob, so each specifier is rewritten to a shim module that reads the dashboard's own instance off
 * `globalThis`: one React, one SDK. An app's `@hundredfold/app` shim is its own, built over the same SDK with the names
 * that depend on the app (`shared`, `openTab`) bound to it. Any other bare specifier is refused up front with its name,
 * where the browser would give a bare "failed to resolve". The gateway has already checked the same thing against the
 * build's metafile; this is the second lock, not the first.
 *
 * SECURITY: this is error isolation, not a capability boundary. A loaded app runs in the dashboard's realm with the
 * dashboard's authority, as a plugin did; the operator installed it.
 *
 * The browser half is fetched the first time an app is opened and never before (FR-037), and again only when its
 * `build` changes.
 */
import { authFetch } from '@/lib/auth'
import { installPluginSdk, sdkImportMap, shimSource } from '@/apps/sdk/runtime'
import { isAppId } from './types'

/**
 * Matches the specifier of a static `from '…'`, a side-effect `import '…'`, or
 * a dynamic `import('…')`. Byte-identical to hermes
 * `apps/desktop/src/contrib/runtime-loader.ts:51`, and exported so a test can
 * pin it there: the anchor is the whole safety property, and widening it is how
 * a rewrite starts reaching text that is not an import.
 *
 * What the anchor buys, stated exactly: no string literal is touched, because a
 * literal is only ever rewritten when `import` or `from` immediately precedes
 * it — `notify('react')` and `const label = 'react'` both come through
 * unchanged. What the anchor cannot tell apart is code from a comment quoting
 * the same syntax, so every scan below runs over `codeOnly()` rather than over
 * the raw source.
 */
export const importSpecifierRe = () => /(from\s*|import\s*\(\s*|import\s+)(['"])([^'"]+)\2/g

const QUOTES = new Set(['"', "'", '`'])

/** Index just past the literal opening at `start`. */
function literalEnd(source: string, start: number): number {
  const quote = source[start]
  let cursor = start + 1

  while (cursor < source.length && source[cursor] !== quote) {
    cursor += source[cursor] === '\\' ? 2 : 1
  }

  return cursor + 1
}

/** Index just past the comment opening at `start`, or -1 if none opens there. */
function commentEnd(source: string, start: number): number {
  if (source[start] !== '/') return -1

  if (source[start + 1] === '/') {
    const newline = source.indexOf('\n', start + 2)
    return newline === -1 ? source.length : newline
  }

  if (source[start + 1] === '*') {
    const close = source.indexOf('*/', start + 2)
    return close === -1 ? source.length : close + 2
  }

  return -1
}

/**
 * The source with comment bodies blanked to spaces. Offsets are preserved, so a
 * match found here indexes straight back into the original — which is what lets
 * a scan skip comments while the rewrite still edits the real text. String and
 * template state is tracked only so that a `//` inside a literal (a URL, most
 * often) is not read as the start of a comment.
 */
export function codeOnly(source: string): string {
  const masked = source.split('')
  let cursor = 0

  while (cursor < source.length) {
    const comment = commentEnd(source, cursor)

    if (comment !== -1) {
      while (cursor < comment) masked[cursor++] = ' '
    } else if (QUOTES.has(source[cursor])) {
      cursor = literalEnd(source, cursor)
    } else {
      cursor += 1
    }
  }

  return masked.join('')
}

/** The shim URL for a specifier, or undefined. `Object.hasOwn` rather than
 *  truthiness: the map is an ordinary object, so `map['constructor']` answers
 *  with a function off the prototype and would let `import 'constructor'`
 *  through the allowlist. */
function shimUrl(map: Record<string, string>, specifier: string): string | undefined {
  return Object.hasOwn(map, specifier) ? map[specifier] : undefined
}

/** Rewrite ONLY mapped import specifiers to their live shim blob URLs. */
export function rewriteSpecifiers(source: string, map: Record<string, string>): string {
  let rewritten = ''
  let cursor = 0

  for (const match of codeOnly(source).matchAll(importSpecifierRe())) {
    const [whole, pre, quote, specifier] = match
    const url = shimUrl(map, specifier)
    if (url === undefined) continue

    rewritten += source.slice(cursor, match.index) + `${pre}${quote}${url}${quote}`
    cursor = match.index + whole.length
  }

  return rewritten + source.slice(cursor)
}

/** Bare specifiers this loader cannot resolve — not relative, not a URL, and
 *  not in the SDK map. Surfaced up front so they do not arrive as a cryptic
 *  native "Failed to resolve module specifier" from the blob import. */
export function unsupportedImports(source: string, map: Record<string, string>): string[] {
  const bare = new Set<string>()

  for (const match of codeOnly(source).matchAll(importSpecifierRe())) {
    const specifier = match[3]
    if (!specifier || shimUrl(map, specifier) !== undefined) continue
    // Relative and absolute paths and any URL scheme are the browser's to
    // resolve against the blob, not ours to reject.
    if (/^[./]/.test(specifier) || /^[a-z][a-z0-9+.-]*:/i.test(specifier)) continue
    bare.add(specifier)
  }

  return [...bare]
}


/** The specifier an app's page imports the SDK by. */
export const APP_SDK_SPECIFIER = '@hundredfold/app'

const APP_SDKS_GLOBAL = '__HUNDREDFOLD_APP_SDKS__'

export class AppLoadError extends Error {
  constructor(message: string, readonly kind: 'fetch' | 'import' | 'refused' = 'import') {
    super(message)
    this.name = 'AppLoadError'
  }
}

/** What an app's browser half exports: `default`, `Panel`, `meta`, `commands`, the shared handles, the server stubs. */
export type AppModule = Record<string, unknown>

/** App id to the specifier map its source is rewritten with. Built once per app and tab, and never revoked: every build
 *  of the app, and the data it made, points at these URLs for as long as the tab lives. */
const maps = new Map<string, Record<string, string>>()
let appNamespace: Record<string, unknown> | null = null

async function importMapFor(appId: string): Promise<Record<string, string>> {
  await installPluginSdk()
  const kept = maps.get(appId)
  if (kept) return kept

  // Dynamic, for the reason the plugin SDK's is: the barrel carries the whole floating layer and stays off first paint.
  const sdk = await import('@hundredfold/app')
  appNamespace ??= { ...(sdk as Record<string, unknown>) }
  const registry = ((globalThis as Record<string, unknown>)[APP_SDKS_GLOBAL] ??= {}) as Record<string, object>
  registry[appId] = sdk.appSdkFor(appId, appNamespace)

  const shared = sdkImportMap()
  const url = URL.createObjectURL(
    new Blob([shimSource(`${APP_SDKS_GLOBAL}[${JSON.stringify(appId)}]`, registry[appId]!)], { type: 'text/javascript' }),
  )
  const map = { [APP_SDK_SPECIFIER]: url, react: shared.react!, 'react/jsx-runtime': shared['react/jsx-runtime']! }
  maps.set(appId, map)
  return map
}

/** Evaluate rewritten source as a module. The URL is revoked either way: an import that threw has consumed it. */
async function evaluate(source: string, map: Record<string, string>): Promise<AppModule> {
  const url = URL.createObjectURL(new Blob([rewriteSpecifiers(source, map)], { type: 'text/javascript' }))
  try {
    return (await import(/* @vite-ignore */ url)) as AppModule
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** The address the browser half is fetched from. The `build` makes it cacheable and a new build a new address. */
export function clientUrl(appId: string, build: string | undefined): string {
  return `/api/apps/${encodeURIComponent(appId)}/client.js${build ? `?build=${encodeURIComponent(build)}` : ''}`
}

/** Fetches and evaluates one build of an app's browser half. Prefer `loadAppModule`, which keeps the result. */
export async function importAppModule(appId: string, build: string | undefined): Promise<AppModule> {
  if (!isAppId(appId)) throw new AppLoadError(`"${appId}" is not an app id`, 'refused')
  const response = await authFetch(clientUrl(appId, build))
  if (!response.ok) throw new AppLoadError(`the gateway answered ${response.status} for the page of ${appId}`, 'fetch')
  const source = await response.text()

  const map = await importMapFor(appId)
  const unsupported = unsupportedImports(source, map)
  if (unsupported.length > 0) {
    throw new AppLoadError(`${appId} imports ${unsupported.join(', ')}, which an app's page cannot import. It may import only ${Object.keys(map).join(', ')} and its own files.`, 'refused')
  }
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
