/**
 * Parsing and normalisation for a gateway address a person types into a pairing
 * field. The browser pairing screen already talks to its own origin, so the native
 * shells (desktop and mobile) are the callers.
 */

const ADDRESS_HINT =
  "Enter a gateway address like https://gateway.example.com or gateway.example.com:7777."

export class GatewayAddressError extends Error {
  constructor() {
    super(`Invalid gateway address. ${ADDRESS_HINT}`)
    this.name = "GatewayAddressError"
  }
}

function schemeOf(input: string): string | undefined {
  return /^([a-z][a-z0-9+.-]*):\/\//i.exec(input)?.[1]
}

function parseUrl(input: string): URL {
  try {
    return new URL(input)
  } catch {
    throw new GatewayAddressError()
  }
}

function validHostname(hostname: string): boolean {
  if (!hostname) return false
  if (hostname.startsWith("[")) return true
  return !hostname.startsWith(".") && !hostname.includes("..")
}

function hasOnlyOrigin(url: URL): boolean {
  // Credentials, query strings and fragments are never part of a gateway origin.
  return !url.username
    && !url.password
    && !url.search
    && !url.hash
}

function assertUsableUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new GatewayAddressError()
  if (!validHostname(url.hostname) || !hasOnlyOrigin(url)) throw new GatewayAddressError()
}

function parseGatewayAddress(raw: string): { url: URL; explicitScheme: boolean } {
  const trimmed = raw.trim()
  if (!trimmed || /[\s\u0000-\u001f\u007f\\]/.test(trimmed) || trimmed.startsWith("/")) {
    throw new GatewayAddressError()
  }
  const explicitScheme = schemeOf(trimmed)
  if (explicitScheme && !/^https?$/i.test(explicitScheme)) throw new GatewayAddressError()
  const url = parseUrl(explicitScheme ? trimmed : `https://${trimmed}`)
  assertUsableUrl(url)
  return { url, explicitScheme: explicitScheme !== undefined }
}

function ipv4Octets(host: string): number[] | undefined {
  const parts = host.split(".")
  if (parts.length !== 4) return undefined
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN))
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) ? octets : undefined
}

function isLoopbackOrPrivate(first: number, second: number): boolean {
  return first === 127 // loopback
    || first === 10 // RFC 1918
    || (first === 172 && second >= 16 && second <= 31) // RFC 1918
    || (first === 192 && second === 168) // RFC 1918
}

function isLinkLocalOrTailscale(first: number, second: number): boolean {
  return (first === 169 && second === 254) // link-local
    || (first === 100 && second >= 64 && second <= 127) // Tailscale / CGNAT
}

function isLocalIpv4(octets: number[]): boolean {
  const [first, second] = octets as [number, number, number, number]
  return isLoopbackOrPrivate(first, second) || isLinkLocalOrTailscale(first, second)
}

function isLocalIpv6(host: string): boolean {
  if (host === "::1") return true
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (mapped) {
    const high = Number.parseInt(mapped[1]!, 16)
    const low = Number.parseInt(mapped[2]!, 16)
    return isLocalIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
  }
  const first = Number.parseInt(host.split(":")[0] || "0", 16)
  if (!Number.isFinite(first)) return false
  return (first & 0xfe00) === 0xfc00 // unique local (includes Tailscale's fd7a:115c:a1e0::/48)
    || (first & 0xffc0) === 0xfe80 // link-local
}

/** Hosts where a plain-HTTP fallback is legitimate: loopback, LAN, mDNS and Tailscale. */
export function isLocalGatewayHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (host === "localhost" || host.endsWith(".localhost")) return true
  if (host.endsWith(".local") || host.endsWith(".ts.net")) return true
  if (host.includes(":")) return isLocalIpv6(host)
  const octets = ipv4Octets(host)
  return octets !== undefined && isLocalIpv4(octets)
}

/** A strict parse for origins the app already stores or receives from the shell. */
export function canonicalGatewayOrigin(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("Invalid native gateway origin")
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw new Error("Invalid native gateway origin")
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("Native gateway profiles require a bare origin")
  }
  return url.origin
}

/**
 * The canonical origins to try for a typed address, in order. A bare host gets
 * https first, and only a host that looks local gets an http fallback so a public
 * domain can never silently downgrade. An explicit scheme is never changed.
 */
export function gatewayAddressCandidates(raw: string): string[] {
  const { url, explicitScheme } = parseGatewayAddress(raw)
  const origin = url.origin
  if (explicitScheme || !isLocalGatewayHost(url.hostname)) return [origin]
  const fallback = new URL(origin)
  fallback.protocol = "http:"
  return [origin, fallback.origin]
}

/** The first (preferred) origin for a typed gateway address. */
export function normalizeGatewayAddress(raw: string): string {
  return gatewayAddressCandidates(raw)[0]!
}
