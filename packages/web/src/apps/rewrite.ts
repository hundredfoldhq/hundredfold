/**
 * Turning an app's browser half into a module: the import rewrite, the `@hundredfold/app` shim and the evaluation.
 * Shared by the loader and by an installed app's frame (apps/frame/), and free of anything that reaches the gateway.
 */
import { sharedImportMap, shimSource } from '@/apps/sdk/runtime'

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

/** The specifier an app's page imports the SDK by. */
export const APP_SDK_SPECIFIER = '@hundredfold/app'

const APP_SDKS_GLOBAL = '__HUNDREDFOLD_APP_SDKS__'

/** What an app's browser half exports: `default`, `Panel`, `meta`, `commands`, the shared handles, the server stubs. */
export type AppModule = Record<string, unknown>

/** The specifier map an app's source is rewritten with, built over that app's own SDK namespace. */
export function appImportMap(appId: string, sdk: Record<string, unknown>): Record<string, string> {
  const registry = ((globalThis as Record<string, unknown>)[APP_SDKS_GLOBAL] ??= {}) as Record<string, object>
  registry[appId] = sdk
  const url = URL.createObjectURL(
    new Blob([shimSource(`${APP_SDKS_GLOBAL}[${JSON.stringify(appId)}]`, sdk)], { type: 'text/javascript' }),
  )
  return { [APP_SDK_SPECIFIER]: url, ...sharedImportMap() }
}

/** Evaluate rewritten source as a module. The URL is revoked either way: an import that threw has consumed it. */
export async function evaluate(source: string, map: Record<string, string>): Promise<AppModule> {
  const url = URL.createObjectURL(new Blob([rewriteSpecifiers(source, map)], { type: 'text/javascript' }))
  try {
    return (await import(/* @vite-ignore */ url)) as AppModule
  } finally {
    URL.revokeObjectURL(url)
  }
}
