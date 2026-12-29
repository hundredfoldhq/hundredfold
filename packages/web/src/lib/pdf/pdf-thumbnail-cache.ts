/**
 * The first-page thumbnails the Files tab has drawn, kept so that a tab shown again, or a tile that scrolls back into
 * view, is not drawn twice. An entry is a picture (an object URL) or a failure, keyed by the attachment's address: an
 * attachment's id never changes (a replace makes a new one), so nothing here goes stale. A tile on an entry pins it, and
 * an entry nothing pins is the first to go when the cache is full, its URL revoked. A failure is remembered too, so a
 * PDF that cannot be drawn is not fetched again each time its tile appears.
 *
 * Small and free of pdf.js on purpose: the task page loads this; the renderer itself is a chunk of its own.
 */

export const THUMBNAIL_CACHE_LIMIT = 40

export type ThumbnailEntry = { failed: false; url: string } | { failed: true; url: null }

interface Held {
  entry: ThumbnailEntry
  pins: number
}

// Oldest first: a Map keeps insertion order, and a use moves an entry to the end.
const held = new Map<string, Held>()

function trim(): void {
  if (held.size <= THUMBNAIL_CACHE_LIMIT) return
  for (const [key, slot] of held) {
    if (held.size <= THUMBNAIL_CACHE_LIMIT) return
    if (slot.pins > 0) continue
    held.delete(key)
    if (slot.entry.url !== null) URL.revokeObjectURL(slot.entry.url)
  }
}

/** What a tile holds: the entry, and the release to call when it stops showing it. */
export interface Pinned {
  entry: ThumbnailEntry
  release: () => void
}

function pin(key: string, slot: Held): Pinned {
  // Reading an entry makes it the most recently used.
  held.delete(key)
  held.set(key, slot)
  slot.pins += 1
  let released = false
  return {
    entry: slot.entry,
    release: () => {
      if (released) return
      released = true
      slot.pins -= 1
      trim()
    },
  }
}

/** The entry for `key`, pinned, if there is one. */
export function acquireThumbnail(key: string): Pinned | undefined {
  const slot = held.get(key)
  return slot ? pin(key, slot) : undefined
}

/**
 * Stores a result for `key` and returns what the cache holds for it, pinned (so the entry just made cannot be the one
 * a full cache drops). An entry that is already there wins (two tiles of one file drew it at once): the URL just made
 * is revoked, and the earlier one is returned.
 */
export function storeThumbnail(key: string, result: { url: string } | { failed: true }): Pinned {
  const existing = held.get(key)
  if (existing) {
    if ("url" in result) URL.revokeObjectURL(result.url)
    return pin(key, existing)
  }
  const entry: ThumbnailEntry = "url" in result ? { failed: false, url: result.url } : { failed: true, url: null }
  const slot: Held = { entry, pins: 0 }
  held.set(key, slot)
  const pinned = pin(key, slot)
  trim()
  return pinned
}

/** Empties the cache, revoking every URL: for tests. */
export function clearThumbnailCache(): void {
  for (const slot of held.values()) if (slot.entry.url !== null) URL.revokeObjectURL(slot.entry.url)
  held.clear()
}

export function thumbnailCacheSize(): number {
  return held.size
}
