/**
 * Per-gateway layout in the native app.
 *
 * Every paired gateway is opened by the same bundled page, so they share one
 * `localStorage`. What that storage holds about a gateway (its open tabs and
 * split layout, read positions, drafts of notes, which sections are folded)
 * names sessions and Todos of that gateway and means nothing under another. The stored
 * display settings carry the gateway's identity too (its name, its COO's and operator's
 * names), and those fields of them are handed over the same way.
 *
 * The live keys always belong to the active gateway. Switching moves them into
 * a stash held under the outgoing gateway's own key and brings the incoming
 * gateway's stash back, so switching back restores its tabs, and nothing of
 * one gateway is ever readable while another is open. Forgetting a gateway
 * deletes its stash with it.
 *
 * The live keys also record who they belong to (the owner marker). The shell's record of the
 * active gateway can be newer than this storage after a kill, and the marker is how startup
 * notices live keys that are not the active gateway's and puts them away.
 */

import { isAppStorageOf } from "./app-storage-keys"

/**
 * Keys that describe the active gateway and live under a stash while it is not. A key belongs here
 * when its value names something of a gateway: a session, a Todo, a note, a person, a label.
 * Anything else (theme, widths, folding of generic sections) is the person's and stays put.
 * `native-gateway-layout.test.ts` scans every storage writer in the app against this list and
 * the list of keys that are deliberately not here, so a new key has to be put on one of them.
 */
export const PROFILE_BOUND_KEYS = [
  "hundredfold-chat-tabs",
  "hundredfold-chat-working-set",
  "hundredfold-chat-split-layout",
  "hundredfold-chat-inspector",
  "hundredfold-chat-new-session-selector",
  "hundredfold-tab-unread",
  "hundredfold-mobile-session-tabs",
  "hundredfold-read-sessions",
  "hundredfold-sidebar-collapsed",
  "hundredfold-sidebar-expanded",
  "hundredfold-sidebar-tree-collapsed",
  "hundredfold:notes:last-location:v1",
  // Which of the gateway's note shelves and folders were left open.
  "hundredfold:notes-folds:v1",
  // The last change of an agent's seen in each note, by account.
  "hundredfold:notes-seen",
  "hundredfold-todos-tab-location",
  "hundredfold-board-filters",
  "hundredfold-command-recent",
  // Whether this gateway has been through onboarding: another gateway may not have.
  "hundredfold-onboarded",
  // That this gateway's layout was left with no tab open: it goes with that layout.
  "hundredfold-workspace-empty",
  // The apps, icons and order the navigation was last drawn from (nav-cache.ts).
  "hundredfold-nav-cache",
  // The jobs and hooks the row about notes was dismissed over, by id or name.
  "hundredfold:notes-kept-out-dismissed:v1",
] as const

export const PROFILE_BOUND_PREFIXES = [
  "hundredfold-intermediate-",
  "hundredfold-view-mode-",
  "hundredfold:note-draft:v1:",
  "hundredfold-sub-board-tab:",
  "hundredfold-board-tab:",
  // What plugins stored while they ran: still that gateway's, and removed with it.
  "hundredfold.plugin.",
] as const

/**
 * One stored key holds the person's display settings and the gateway's identity together. These fields of
 * it come from the gateway (its name, its COO's and operator's names, overrides keyed by its employees) and
 * are stashed with the gateway; the rest (text size, accent, language, emoji style) stays the person's.
 */
export const SETTINGS_KEY = "hundredfold-settings"
export const GATEWAY_SETTINGS_FIELDS = [
  "companyName",
  "portalName",
  "portalEmoji",
  "operatorName",
  "operatorEmoji",
  "employeeOverrides",
] as const
/** Where a stash keeps the gateway's settings fields. Never a live key. */
const STASHED_SETTINGS = `${SETTINGS_KEY}#gateway`

/** Session-scoped keys that name gateway content too. Cleared, never stashed: they end with the window anyway. */
export const SESSION_BOUND_KEYS = [
  "hundredfold-board-tree-open",
  // The first message of a gateway's onboarding chat, waiting for that chat to open.
  "hundredfold-onboarding-seed",
] as const

/** The stash of one gateway. Not a profile-bound key itself, so a stash is never stashed. */
const STASH_PREFIX = "hundredfold.native.gateway-layout:"
/** Which gateway the live keys belong to. Not profile-bound either. */
const OWNER_KEY = "hundredfold.native.gateway-layout-owner"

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
      if (typeof value === "string" && (isProfileBound(key) || key === STASHED_SETTINGS)) state[key] = value
    }
    return state
  } catch {
    return {}
  }
}

const switchListeners = new Set<() => void>()

/**
 * Run `listener` after the live keys have changed hands, so a module that holds what it read from
 * them in memory can forget it. Returns the way to stop listening.
 */
export function onGatewayLayoutSwitch(listener: () => void): () => void {
  switchListeners.add(listener)
  return () => switchListeners.delete(listener)
}

function announceSwitch(): void {
  for (const listener of switchListeners) {
    try {
      listener()
    } catch {
      // One module failing to forget must not stop the others, or the switch.
    }
  }
}

function claim(storage: Storage, owner: string | undefined): void {
  try {
    if (owner) storage.setItem(OWNER_KEY, owner)
    else storage.removeItem(OWNER_KEY)
  } catch {
    // Without the marker a later startup trusts the record, as before.
  }
}

/**
 * Hand the live profile-bound keys from the gateway being left (`from`) to its stash,
 * and fill them from the stash of the gateway being opened (`to`). With no `from` the
 * live keys belong to nobody and are dropped; with no `to` they are left empty.
 */
export function switchProfileBoundStorage(storage: Storage, from: string | undefined, to: string | undefined): void {
  if (from !== undefined && from === to) return
  const live = takeLiveKeys(storage)
  clearSessionBound()
  if (from) stashLiveKeys(storage, from, live)
  if (to) restoreStash(storage, to)
  claim(storage, to)
  announceSwitch()
}

/** Every live profile-bound key and its value, and the gateway's settings fields, removed from storage. */
function takeLiveKeys(storage: Storage): StashedState {
  const live: StashedState = {}
  for (const key of storedKeys(storage)) {
    if (!isProfileBound(key)) continue
    const value = storage.getItem(key)
    if (value !== null) live[key] = value
    storage.removeItem(key)
  }
  const settings = takeGatewaySettings(storage)
  if (settings !== undefined) live[STASHED_SETTINGS] = settings
  return live
}

function readSettingsObject(storage: Storage): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(SETTINGS_KEY) ?? "{}")
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/**
 * The gateway's fields of the stored settings, removed from them, as JSON; undefined when there are none.
 * Settings that cannot be read are dropped whole: they may hold the gateway's name, and the defaults
 * are what a fresh install shows.
 */
function takeGatewaySettings(storage: Storage): string | undefined {
  const settings = readSettingsObject(storage)
  if (!settings) {
    storage.removeItem(SETTINGS_KEY)
    return undefined
  }
  const taken: Record<string, unknown> = {}
  for (const field of GATEWAY_SETTINGS_FIELDS) {
    if (!(field in settings)) continue
    taken[field] = settings[field]
    delete settings[field]
  }
  if (Object.keys(taken).length === 0) return undefined
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    storage.removeItem(SETTINGS_KEY)
  }
  return JSON.stringify(taken)
}

/** Put a gateway's stashed settings fields back into the stored settings, leaving the person's as they are. */
function restoreGatewaySettings(storage: Storage, stashed: string): void {
  let taken: unknown
  try {
    taken = JSON.parse(stashed)
  } catch {
    return
  }
  if (typeof taken !== "object" || taken === null || Array.isArray(taken)) return
  const settings = readSettingsObject(storage) ?? {}
  for (const field of GATEWAY_SETTINGS_FIELDS) {
    if (field in taken) settings[field] = (taken as Record<string, unknown>)[field]
  }
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Nothing to restore into; the gateway's own names come back from it once it answers.
  }
}

function stashLiveKeys(storage: Storage, profileId: string, live: StashedState): void {
  try {
    if (Object.keys(live).length > 0) storage.setItem(stashKey(profileId), JSON.stringify(live))
    else storage.removeItem(stashKey(profileId))
  } catch {
    // A full storage loses this gateway's layout, never the isolation: the live keys are already cleared.
  }
}

function restoreStash(storage: Storage, profileId: string): void {
  for (const [key, value] of Object.entries(readStash(storage, profileId))) {
    if (key === STASHED_SETTINGS) {
      restoreGatewaySettings(storage, value)
      continue
    }
    try {
      storage.setItem(key, value)
    } catch {
      // Nothing to restore into; the gateway opens with its default layout.
    }
  }
}

function clearSessionBound(): void {
  if (typeof sessionStorage === "undefined") return
  for (const key of SESSION_BOUND_KEYS) {
    try {
      sessionStorage.removeItem(key)
    } catch {
      // Not there to clear.
    }
  }
}

/**
 * At startup, before anything reads the live keys: make them the active gateway's. The shell's record
 * can name a gateway that this storage never got to hand the keys to (the app was killed between a
 * switch and the page's storage being written), so keys marked as another gateway's are stashed for
 * that gateway, or dropped when it is no longer paired. Keys with no marker are taken as the active
 * gateway's, which is what they were before the marker existed.
 */
export function reconcileProfileBoundStorage(storage: Storage, activeId: string | undefined, pairedIds: readonly string[]): void {
  let owner: string | null
  try {
    owner = storage.getItem(OWNER_KEY)
  } catch {
    return
  }
  if (owner === (activeId ?? null)) return
  if (owner === null) {
    claim(storage, activeId)
    return
  }
  switchProfileBoundStorage(storage, pairedIds.includes(owner) ? owner : undefined, activeId)
}

/** Drop everything held for a gateway that is no longer paired. */
export function forgetProfileBoundStorage(storage: Storage, profileId: string): void {
  storage.removeItem(stashKey(profileId))
  // What its apps stored has the gateway in its name, and is never moved to a stash.
  for (const key of storedKeys(storage)) if (isAppStorageOf(key, profileId)) storage.removeItem(key)
}
