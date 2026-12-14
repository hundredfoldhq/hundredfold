/**
 * Per-gateway layout in the native app.
 *
 * Every paired gateway is opened by the same bundled page, so they share one
 * `localStorage`. What that storage holds about a gateway (its open tabs and
 * split layout, read positions, drafts of notes, which sections are folded)
 * names sessions and Todos of that gateway and means nothing under another.
 *
 * The live keys always belong to the active gateway. Switching moves them into
 * a stash held under the outgoing gateway's own key and brings the incoming
 * gateway's stash back, so switching back restores its tabs, and nothing of
 * one gateway is ever readable while another is open. Forgetting a gateway
 * deletes its stash with it.
 */

/** Keys that describe the active gateway and live under a stash while it is not. */
export const PROFILE_BOUND_KEYS = [
  "hundredfold-chat-tabs",
  "hundredfold-chat-working-set",
  "hundredfold-chat-split-layout",
  "hundredfold-tab-unread",
  "hundredfold-mobile-session-tabs",
  "hundredfold-read-sessions",
  "hundredfold-stale-chat-dismissals",
  "hundredfold-sidebar-collapsed",
  "hundredfold-sidebar-expanded",
  "hundredfold-notes-last-location",
  "hundredfold-todos-tab-location",
] as const

export const PROFILE_BOUND_PREFIXES = [
  "hundredfold-intermediate-",
  "hundredfold-view-mode-",
  "hundredfold-note-draft-",
  "hundredfold-sub-board-tab:",
] as const

/** The stash of one gateway. Not a profile-bound key itself, so a stash is never stashed. */
const STASH_PREFIX = "hundredfold.native.gateway-layout:"

type StashedState = Record<string, string>

function isProfileBound(key: string): boolean {
  return (PROFILE_BOUND_KEYS as readonly string[]).includes(key) || PROFILE_BOUND_PREFIXES.some((prefix) => key.startsWith(prefix))
}

function storedKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key): key is string => key !== null)
}

function stashKey(profileId: string): string {
  return `${STASH_PREFIX}${profileId}`
}

function readStash(storage: Storage, profileId: string): StashedState {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(stashKey(profileId)) ?? "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    const state: StashedState = {}
    for (const [key, value] of Object.entries(parsed)) {
      // A stash restores only what is profile-bound, so a hand-edited one cannot write anything else.
      if (typeof value === "string" && isProfileBound(key)) state[key] = value
    }
    return state
  } catch {
    return {}
  }
}

/**
 * Hand the live profile-bound keys from the gateway being left (`from`) to its stash,
 * and fill them from the stash of the gateway being opened (`to`). With no `from` the
 * live keys belong to nobody and are dropped; with no `to` they are left empty.
 */
export function switchProfileBoundStorage(storage: Storage, from: string | undefined, to: string | undefined): void {
  const live: StashedState = {}
  for (const key of storedKeys(storage)) {
    if (!isProfileBound(key)) continue
    const value = storage.getItem(key)
    if (value !== null) live[key] = value
    storage.removeItem(key)
  }
  if (from) {
    try {
      if (Object.keys(live).length > 0) storage.setItem(stashKey(from), JSON.stringify(live))
      else storage.removeItem(stashKey(from))
    } catch {
      // A full storage loses this gateway's layout, never the isolation: the live keys are already cleared.
    }
  }
  if (!to) return
  for (const [key, value] of Object.entries(readStash(storage, to))) {
    try {
      storage.setItem(key, value)
    } catch {
      // Nothing to restore into; the gateway opens with its default layout.
    }
  }
}

/** Drop everything held for a gateway that is no longer paired. */
export function forgetProfileBoundStorage(storage: Storage, profileId: string): void {
  storage.removeItem(stashKey(profileId))
}
