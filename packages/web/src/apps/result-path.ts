import { appPath } from './types'

/** A backslash, a control character or a space at either end changes what a browser reads an address as. */
const UNSAFE_CHARS = /[\\\u0000-\u001f\u007f]|^\s|\s$/
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i

function staysBelow(path: string): boolean {
  if (UNSAFE_CHARS.test(path) || HAS_SCHEME.test(path) || path.startsWith('//')) return false
  let pathname: string
  try {
    pathname = decodeURIComponent(path.split(/[?#]/, 1)[0]!)
  } catch {
    return false
  }
  return !UNSAFE_CHARS.test(pathname) && !pathname.split('/').some((step) => step === '.' || step === '..')
}

/**
 * Where a search result opens. The path is the app's own word, so it is only ever read below `/apps/<id>`: another
 * host, a scheme or a step out of it opens the app's page instead. The gateway drops these too.
 */
export function appResultHref(appId: string, path: unknown): string {
  return typeof path === 'string' && path && staysBelow(path) ? appPath(appId, path) : appPath(appId)
}
