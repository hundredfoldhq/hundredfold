import { matchAppRoute } from "@/lib/app-routes"
import { sameOriginPath } from "@/lib/gateway-file"

/**
 * The app's own route a link points at, as a root-relative path with its query and hash, or null for anything else.
 * A root-relative address or an absolute one on the active gateway's own origin (in a browser, the page's own) counts when its path is one the router
 * renders (`/todos/...`, `/file?...`, `/chat/...`, `/` with a query); the plugin splat does not, since any
 * unknown path would match it. Such a link is followed with the router (in place, no browser tab).
 */
export function appRouteHref(href: string | undefined): string | null {
  if (!href) return null
  const path = sameOriginPath(href)
  if (path === null || path.startsWith("//") || path.includes("\\")) return null
  const end = path.search(/[?#]/)
  const pathname = end === -1 ? path : path.slice(0, end)
  if (pathname.includes("..") || pathname.includes("//")) return null
  const route = matchAppRoute(pathname)
  return route && route.id !== "plugin-contributed" ? path : null
}
