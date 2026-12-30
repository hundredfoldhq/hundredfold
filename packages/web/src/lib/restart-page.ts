import { matchAppRoute } from "./app-routes"

/** A base that no address of the app has, so that a path naming another host is told apart from one that does not. */
const BASE = "http://app.invalid"

/** `path` if it is a path of this app, with its query and hash, and the root otherwise. */
function ownPath(path: string): string {
  if (!path.startsWith("/")) return "/"
  const url = new URL(path, BASE)
  return url.origin === BASE && matchAppRoute(url.pathname) ? path : "/"
}

/** Load the app again, from its root or on a page of its own, dropping everything the page holds in memory. */
export function restartPage(path = "/"): void {
  const own = ownPath(path)
  const { pathname, search } = window.location
  if (own.startsWith(`${pathname}${search}#`)) {
    // Replacing an address with itself and a fragment only scrolls: this page would stay.
    window.history.replaceState(null, "", own)
    window.location.reload()
    return
  }
  window.location.replace(own)
}
