import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACK_MS, FIRST_MS, watchPage, type PageWatch } from '../page-watch'

const show = vi.fn<(shown: boolean) => void>()
const ask = vi.fn<() => void>()
const lost = vi.fn<(reason: 'late' | 'left') => void>()
let watch: PageWatch

beforeEach(() => {
  vi.useFakeTimers()
  for (const each of [show, ask, lost]) each.mockReset()
  watch = watchPage({ show, ask, lost })
  watch.awaited()
})
afterEach(() => vi.useRealTimers())

const shown = () => show.mock.lastCall?.[0]

describe('the page in a browser’s frame', () => {
  it('is shown once it says it is ready, and given up when it never does', () => {
    expect(shown()).toBe(false)
    vi.advanceTimersByTime(FIRST_MS - 1)
    expect(lost).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(lost).toHaveBeenCalledExactlyOnceWith('late')
  })

  it.each([['before', true], ['after', false]])('stays, when its loading is heard of %s that it is ready', (_when, first) => {
    if (first) watch.loaded()
    watch.ready()
    if (!first) watch.loaded()
    expect(shown()).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(lost).not.toHaveBeenCalled()
  })

  it('is hidden as it goes, and shown again when it is back in time', () => {
    watch.ready()
    watch.loaded()
    watch.gone()
    expect(shown()).toBe(false)
    vi.advanceTimersByTime(BACK_MS - 1)
    watch.ready()
    watch.loaded()
    expect(shown()).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(lost).not.toHaveBeenCalled()
  })

  it('is taken down when another page comes, said or unsaid', () => {
    for (const said of [true, false]) {
      lost.mockClear()
      watch.awaited()
      watch.ready()
      watch.loaded()
      if (said) watch.gone()
      watch.loaded()
      expect(shown()).toBe(false)
      vi.advanceTimersByTime(BACK_MS)
      expect(lost).toHaveBeenCalledExactlyOnceWith('left')
    }
  })

  it('stays when a browser says that something loaded which it had refused', () => {
    watch.ready()
    watch.loaded()
    watch.loaded()
    expect(ask).toHaveBeenCalledTimes(1)
    watch.here()
    expect(shown()).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(lost).not.toHaveBeenCalled()
  })

  it('is not given up while the window is out of sight', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    vi.advanceTimersByTime(FIRST_MS * 3)
    expect(lost).not.toHaveBeenCalled()
    hidden.mockRestore()
    vi.advanceTimersByTime(FIRST_MS)
    expect(lost).toHaveBeenCalledTimes(1)
  })

  it('is watched no longer once its frame is taken down', () => {
    watch.stop()
    vi.advanceTimersByTime(60_000)
    expect(lost).not.toHaveBeenCalled()
  })
})
