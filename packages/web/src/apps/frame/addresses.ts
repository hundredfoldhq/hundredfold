/** Checks on the addresses an app frame names, before the dashboard goes to any of them. All of it is hostile input. */

export function refuse(what: string): never {
  throw new Error(`not allowed: ${what}`)
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : refuse('that argument must be a string')
}

/** The dashboard keeps where it is, more than once: an address with no limit could fill its storage. */
const MAX_PATH = 2_000

/** A path inside the dashboard: never another origin's. */
export function dashboardPath(value: unknown): string {
  const path = text(value)
  if (path.length > MAX_PATH) refuse('that address is too long')
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : refuse(`"${path}" is not a page of the dashboard`)
}

const hostName = (url: URL) => url.hostname.replace(/\.+$/, '')
const portOf = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80')
/** `URL` has already put every spelling of an IPv4 address into dotted form, and of an IPv6 one into its short form. */
const isLoopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || /^127\.|^\[::ffff:7f/.test(host) || ['0.0.0.0', '[::1]', '[::]'].includes(host)

/**
 * A web address that may open in the person's browser. Never the gateway's own: a browser signed in there runs an app's
 * page with the dashboard's full authority. Another name the same gateway answers to cannot be known from here.
 */
export function webAddress(value: unknown, gateway: string): string {
  const url = new URL(text(value))
  if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse('only web links open outside the app')
  const host = hostName(url)
  // An address some shells keep in their own window (navigation.rs).
  if (host === 'tauri.localhost') refuse('that address is the app\u2019s own')
  const own = new URL(gateway)
  if (portOf(url) === portOf(own) && (host === hostName(own) || isLoopback(host))) refuse('that address is the gateway\u2019s own')
  return url.href
}

/** A file under the app's `assets/` folder, as the rest of its address there: no part of it can climb out. */
export function assetPath(value: unknown): string {
  const path = text(value).split(/[?#]/)[0]!
  return path
    .split('/')
    .map((part) => {
      const name = decodeURIComponent(part)
      return name === '' || name === '.' || name === '..' || /[/\\]/.test(name) ? refuse(`"${path}" is not a file of the app`) : encodeURIComponent(name)
    })
    .join('/')
}
