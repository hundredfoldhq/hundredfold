/**
 * The dashboard's own React, where an app's page reads it.
 *
 * An app's browser half writes `import ... from 'react'`, which a blob cannot resolve, so the loader (apps/loader.ts)
 * rewrites each specifier to a shim module that reads the live namespace back off `globalThis`. One React is the
 * mechanism rather than a convenience: a page that resolved a second one would get a second dispatcher and every hook it
 * called would throw. The `@hundredfold/app` shim is made per app by the loader, with `shimSource` below.
 *
 * Export names are derived from the namespace instead of listed here, so adding an export cannot leave a shim behind.
 */
import * as React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'

/** The shared specifiers, each with the global its shim reads and the namespace put there. */
const SHARED = {
  react: ['__HUNDREDFOLD_REACT__', React],
  'react/jsx-runtime': ['__HUNDREDFOLD_REACT_JSX__', jsxRuntime],
} as const

/** A name a shim can destructure. Anything else would be a syntax error in the
 *  generated module, and no import could have named it anyway. */
const BINDING_NAME = /^[A-Za-z_$][\w$]*$/

/**
 * A shim module that re-exports one global namespace's live members. Exported
 * so a test can hand it a namespace and read the names back, which is the only
 * way to prove the list is derived rather than written down.
 */
export function shimSource(globalKey: string, namespace: object): string {
  const names = Object.keys(namespace).filter(
    (name) => name !== 'default' && BINDING_NAME.test(name),
  )

  return (
    `const m = globalThis.${globalKey};\n` +
    `export default m.default ?? m;\n` +
    // `export const { } = m` is a syntax error, so a namespace with nothing to
    // destructure emits no destructuring at all.
    (names.length > 0 ? `export const { ${names.join(', ')} } = m;\n` : '')
  )
}

let cached: Record<keyof typeof SHARED, string> | null = null

/**
 * `react` and `react/jsx-runtime` to their shim URLs, installing the globals the shims read. Built once per tab and
 * never revoked: every rewritten page points at these URLs for as long as it is loaded.
 */
export function sharedImportMap(): Record<keyof typeof SHARED, string> {
  cached ??= Object.fromEntries(
    Object.entries(SHARED).map(([specifier, [key, namespace]]) => {
      Object.assign(globalThis, { [key]: namespace })
      return [specifier, URL.createObjectURL(new Blob([shimSource(key, namespace)], { type: 'text/javascript' }))]
    }),
  ) as Record<keyof typeof SHARED, string>
  return cached
}
