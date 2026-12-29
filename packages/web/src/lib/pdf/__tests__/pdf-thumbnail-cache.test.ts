import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireThumbnail, clearThumbnailCache, storeThumbnail, thumbnailCacheSize, THUMBNAIL_CACHE_LIMIT } from '@/lib/pdf/pdf-thumbnail-cache'

let revoke: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  clearThumbnailCache()
  revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

const key = (n: number) => `/api/work-items/T-1/attachments/wia_${n}`
const url = (n: number) => `blob:thumb-${n}`

describe('the thumbnail cache', () => {
  it('holds 40 entries, and an entry past that evicts the least recently used and revokes its URL', () => {
    expect(THUMBNAIL_CACHE_LIMIT).toBe(40)
    for (let n = 0; n < 40; n++) storeThumbnail(key(n), { url: url(n) }).release()
    expect(thumbnailCacheSize()).toBe(40)
    expect(revoke).not.toHaveBeenCalled()
    // Using entry 0 makes it the newest, so 1 is the one to go.
    acquireThumbnail(key(0))!.release()
    storeThumbnail(key(40), { url: url(40) }).release()
    expect(thumbnailCacheSize()).toBe(40)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(revoke).toHaveBeenCalledWith(url(1))
    expect(acquireThumbnail(key(1))).toBeUndefined()
    expect(acquireThumbnail(key(0))).toBeDefined()
  })

  it('never evicts an entry a tile has pinned, and takes it once the tile lets go', () => {
    const pinned = storeThumbnail(key(0), { url: url(0) })
    for (let n = 1; n <= 45; n++) storeThumbnail(key(n), { url: url(n) }).release()
    expect(revoke).not.toHaveBeenCalledWith(url(0))
    expect(thumbnailCacheSize()).toBe(40)
    // Two holders: the first to let go changes nothing.
    const second = acquireThumbnail(key(0))!
    pinned.release()
    pinned.release()
    for (let n = 100; n < 140; n++) storeThumbnail(key(n), { url: url(n) }).release()
    expect(revoke).not.toHaveBeenCalledWith(url(0))
    second.release()
    expect(revoke).not.toHaveBeenCalledWith(url(0))
    // Nothing holds it now, and it is the oldest: the next entry past the limit takes it.
    storeThumbnail(key(200), { url: url(200) }).release()
    expect(revoke).toHaveBeenCalledWith(url(0))
  })

  it('lets the cache grow past its limit while every entry is pinned, rather than revoke one in use', () => {
    const holds = Array.from({ length: 42 }, (_, n) => storeThumbnail(key(n), { url: url(n) }))
    expect(thumbnailCacheSize()).toBe(42)
    expect(revoke).not.toHaveBeenCalled()
    holds.forEach((hold) => hold.release())
    expect(thumbnailCacheSize()).toBe(40)
    expect(revoke).toHaveBeenCalledTimes(2)
  })

  it('never evicts the entry it has just stored for a tile, even with the cache full of pinned ones', () => {
    const holds = Array.from({ length: 40 }, (_, n) => storeThumbnail(key(n), { url: url(n) }))
    const fresh = storeThumbnail(key(99), { url: url(99) })
    expect(revoke).not.toHaveBeenCalled()
    expect(fresh.entry).toEqual({ failed: false, url: url(99) })
    holds.forEach((hold) => hold.release())
    fresh.release()
  })

  it('remembers a failure as a failure under the same key, so the file is not asked for again', () => {
    storeThumbnail(key(7), { failed: true }).release()
    const again = acquireThumbnail(key(7))
    expect(again?.entry).toEqual({ failed: true, url: null })
    again!.release()
    expect(revoke).not.toHaveBeenCalled()
  })

  it('keeps the first of two results for one file and revokes the second URL', () => {
    storeThumbnail(key(1), { url: url(1) }).release()
    const second = storeThumbnail(key(1), { url: 'blob:duplicate' })
    expect(second.entry).toEqual({ failed: false, url: url(1) })
    expect(revoke).toHaveBeenCalledWith('blob:duplicate')
    expect(thumbnailCacheSize()).toBe(1)
  })

  it('has nothing for a key it was not given', () => {
    expect(acquireThumbnail(key(5))).toBeUndefined()
  })
})
