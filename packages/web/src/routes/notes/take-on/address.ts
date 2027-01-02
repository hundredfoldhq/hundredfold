// Where the list is: `/notes/take-on`, and `/notes/take-on/<kind>/<ref>` for one entry of it. Both are the Notes tab's.
import type { JobOrHook, JobOrHookKind } from "./api"

export const TAKE_ON_PATH = "/notes/take-on"
const ADDRESS = /^\/notes\/take-on(?:\/(cron|board_hook|calendar_hook)\/([^/]+))?\/?$/

export const takeOnHref = (item: Pick<JobOrHook, "kind" | "ref">): string => `${TAKE_ON_PATH}/${item.kind}/${encodeURIComponent(item.ref)}`

function decode(segment: string): string {
  try { return decodeURIComponent(segment) } catch { return segment }
}

/** Null for an address that is not the list's; `entry` is the one it names, if it names one. */
export function takeOnAt(pathname: string): { entry: { kind: JobOrHookKind; ref: string } | null } | null {
  const found = ADDRESS.exec(pathname)
  if (!found) return null
  const [, kind, ref] = found
  return { entry: kind && ref ? { kind: kind as JobOrHookKind, ref: decode(ref) } : null }
}
