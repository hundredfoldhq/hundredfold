import { matchPath } from "react-router-dom"

/**
 * Links that open the phone app on a dashboard page: the one definition of their format and of which pages can be linked
 * (specs/023-app-links/design.md). The page in a phone's browser builds one; the app reads it.
 */

const APP_SCHEME = "hundredfold:"
const OPEN_HOST = "open"

/** The pages a link may open. `matchPath` needs every named part, so `/chat/` and `/apps/` alone are not pages. */
const LINKABLE = ["/chat/:sessionId", "/todos/:todoId", "/todos/b/:board", "/apps/:appId/*"] as const

/** Encoded characters that could make a path read differently once decoded; the shell refuses them in a gateway path too. */
const DISGUISED = /%(?:2e|2f|5c|00)|\\/i

/** Whether a path reads the same to everyone who decodes it. */
function isPlain(pathname: string): boolean {
  if (DISGUISED.test(pathname) || pathname.includes("//")) return false
  try {
    decodeURIComponent(pathname)
    return true
  } catch {
    return false
  }
}

/** Whether a dashboard path is one a link may open. */
export function isLinkablePath(pathname: string): boolean {
  return isPlain(pathname) && LINKABLE.some((pattern) => matchPath({ path: pattern, end: true }, pathname) !== null)
}

/**
 * The shareable address of the page a browser is on, if it is one a link may open. A chat's address in the browser is
 * `/?session=<id>`; its link is `/chat/<id>`.
 */
export function linkablePage(address: string): string | undefined {
  const url = parse(address)
  if (!url) return undefined
  const session = url.pathname === "/" ? url.searchParams.get("session") : null
  const page = session ? new URL(`/chat/${encodeURIComponent(session)}`, url) : url
  return isLinkablePath(page.pathname) ? page.href : undefined
}

/** The link that opens an `https` dashboard address in the app. */
export function openInAppHref(address: string): string {
  return `${APP_SCHEME}//${OPEN_HOST}?url=${encodeURIComponent(address)}`
}

/** What a link handed to the app asks for. */
export type AppLink =
  /** A page of the gateway at `origin`. `via` says how it came: the phone handed over the `https` address, or a page offered it. */
  | { kind: "page"; via: "https" | "scheme"; origin: string; path: string; address: string }
  /** An `https` address that is not a page a link may open. */
  | { kind: "elsewhere"; address: string }
  /** `hundredfold://<route>`: a route of the gateway in use. */
  | { kind: "route"; path: string }

function parse(address: string): URL | undefined {
  try {
    return new URL(address)
  } catch {
    return undefined
  }
}

function readAddress(address: string, via: "https" | "scheme"): AppLink | undefined {
  const url = parse(address)
  if (!url || url.protocol !== "https:" || url.username || url.password) return undefined
  if (isLinkablePath(url.pathname)) {
    return { kind: "page", via, origin: url.origin, path: `${url.pathname}${url.search}${url.hash}`, address: url.href }
  }
  return via === "https" ? { kind: "elsewhere", address: url.href } : undefined
}

/** `hundredfold://…`, read by hand: engines disagree on whether a scheme they do not know has a host. */
function readSchemeLink(raw: string): AppLink | undefined {
  const match = /^hundredfold:\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i.exec(raw)
  if (!match) return undefined
  const [, first = "", rest = "", query = ""] = match
  if (first.toLowerCase() === OPEN_HOST && (rest === "" || rest === "/")) {
    return readAddress(new URLSearchParams(query).get("url") ?? "", "scheme")
  }
  const path = `/${first}${rest}`
  return isPlain(path) ? { kind: "route", path: `${path}${query}` } : undefined
}

/** Reads a link the shell was opened with. Undefined for one that means nothing here. */
export function readAppLink(raw: string): AppLink | undefined {
  return raw.toLowerCase().startsWith(APP_SCHEME) ? readSchemeLink(raw) : readAddress(raw, "https")
}
