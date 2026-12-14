import { useEffect, useState } from "react"
import { authFetch } from "@/lib/auth"
import { gatewayTransport } from "@/lib/gateway-transport"
import { nativeBridge } from "@/platform/native-bridge"
import { gatewayFileRef, sameOriginPath } from "@/lib/gateway-file"

/**
 * The native shell serves the bundled dashboard from its own origin under a CSP that
 * only allows `'self'`, `data:` and `blob:` images, and keeps the gateway credential
 * in Rust. A bare `<img src="/api/files/<id>">` therefore asks the bundle for a file
 * it does not have, and no gateway origin could be added to `img-src` without also
 * losing the credential. The bytes have to come through the same transport every other
 * gateway read uses, and be handed to the page as a blob URL.
 *
 * Browsers and the PWA are same-origin with the gateway and send the session cookie on
 * an image request, so they keep the plain URL.
 */
export const BLOB_CACHE_LIMIT = 32
/** Whole videos and viewed files come through here too, so the cache is held to a byte budget as well as a count. */
export const BLOB_CACHE_MAX_BYTES = 48 * 1024 * 1024
/** A blob larger than this is served but never remembered: one big file would push everything else out. */
export const BLOB_CACHE_MAX_ENTRY_BYTES = 8 * 1024 * 1024
const blobCache = new Map<string, Blob>()
let blobCacheBytes = 0

function forget(key: string): void {
  const held = blobCache.get(key)
  if (!held) return
  blobCacheBytes -= held.size
  blobCache.delete(key)
}

function remember(key: string, blob: Blob): void {
  forget(key)
  if (blob.size > BLOB_CACHE_MAX_ENTRY_BYTES) return
  blobCache.set(key, blob)
  blobCacheBytes += blob.size
  while (blobCache.size > BLOB_CACHE_LIMIT || blobCacheBytes > BLOB_CACHE_MAX_BYTES) {
    const oldest = blobCache.keys().next().value
    if (oldest === undefined) break
    forget(oldest)
  }
}

/**
 * The root-relative path the native transport fetches for `url`, or undefined when the page can load it by itself.
 * A root-relative path is one; so is the absolute form of a gateway file on the active gateway's own origin (an
 * address a caller built with the transport's `httpUrl`), reduced to its path with its query kept.
 */
function transportPath(url: string | undefined): string | undefined {
  if (!url || nativeBridge() === undefined) return undefined
  if (url.startsWith("/")) return url.startsWith("//") ? undefined : url
  return gatewayFileRef(url) ? sameOriginPath(url) ?? undefined : undefined
}

export interface GatewayMediaSrc {
  /** What to give `<img src>` / `<a href>`; undefined while a native fetch is in flight. */
  src: string | undefined
  /** The native fetch failed (offline, 4xx/5xx); the caller shows its broken state. */
  failed: boolean
}

/**
 * Where "open in a new tab" points for a gateway file: the address a browser asks the gateway for, with `?inline=1`
 * (without it the file route answers as a download). Undefined where there is no such tab: the native shell serves its
 * pages from its own origin and keeps the gateway credential, and it refuses `blob:` and new windows, so the picture
 * opens in the app's own viewer there. Also undefined for an address that is not a gateway file (only the file route
 * answers `?inline=1`) and while a native fetch is in flight.
 */
export function newTabHref(url: string, media: GatewayMediaSrc): string | undefined {
  if (!url.startsWith("/api/files/")) return undefined
  if (media.src !== url) return undefined
  return `${url}${url.includes("?") ? "&" : "?"}inline=1`
}

export function useGatewayMediaSrc(url: string | undefined): GatewayMediaSrc {
  const path = transportPath(url)
  const viaTransport = path !== undefined
  const [state, setState] = useState<{ url?: string; src?: string; failed: boolean }>({ failed: false })

  useEffect(() => {
    if (!path || !url) return
    let cancelled = false
    let objectUrl: string | undefined
    const key = `${gatewayTransport().profile.id}${path}`
    const publish = (blob: Blob) => {
      objectUrl = URL.createObjectURL(blob)
      if (cancelled) URL.revokeObjectURL(objectUrl)
      else setState({ url, src: objectUrl, failed: false })
    }
    const cached = blobCache.get(key)
    if (cached) {
      publish(cached)
    } else {
      authFetch(path)
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status))
          const blob = await res.blob()
          remember(key, blob)
          publish(blob)
        })
        .catch(() => { if (!cancelled) setState({ url, failed: true }) })
    }
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      // The state may still hold the url just revoked; leaving it would hand a dead
      // blob URL back if this url returns before the next fetch lands.
      setState({ failed: false })
    }
  }, [url, path])

  if (!viaTransport) return { src: url, failed: false }
  // A result belongs to the url it was fetched for; until the new one lands there is no src.
  return state.url === url ? { src: state.src, failed: state.failed } : { src: undefined, failed: false }
}
