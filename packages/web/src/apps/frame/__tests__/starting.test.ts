import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGAIN_MS, FIRST_MS, watchStart } from '../starting'

const again = vi.fn<() => void>()
const lost = vi.fn<() => void>()
let frame: HTMLIFrameElement
let watch: ReturnType<typeof watchStart>

const loads = () => frame.dispatchEvent(new Event('load'))
/** As a frame that is put in anew: it has another window. */
const putIn = () => {
  const parent = frame.parentNode!
  frame.remove()
  parent.appendChild(frame)
}

beforeEach(() => {
  vi.useFakeTimers()
  again.mockReset()
  lost.mockReset()
  frame = document.body.appendChild(document.createElement('iframe'))
  watch = watchStart(frame, { again, lost })
})
afterEach(() => {
  watch.stop()
  frame.remove()
  vi.useRealTimers()
})

describe('an app\u2019s frame as it starts', () => {
  it('is left alone once its page says it is ready, however often it loads after that', () => {
    watch.ready()
    for (let times = 0; times < 3; times += 1) loads()
    vi.advanceTimersByTime(60_000)
    expect(again).not.toHaveBeenCalled()
    expect(lost).not.toHaveBeenCalled()
  })

  it('is put in again when it has loaded and is not ready, twice and no more, and then given up', () => {
    expect(AGAIN_MS).toHaveLength(2)
    for (const [times, ms] of AGAIN_MS.entries()) {
      loads()
      vi.advanceTimersByTime(ms - 1)
      expect(again).toHaveBeenCalledTimes(times)
      vi.advanceTimersByTime(1)
      expect(again).toHaveBeenCalledTimes(times + 1)
    }
    loads()
    vi.advanceTimersByTime(FIRST_MS)
    expect(again).toHaveBeenCalledTimes(2)
    expect(lost).toHaveBeenCalledTimes(1)
  })

  it('is not put in again when it says so a little late', () => {
    loads()
    vi.advanceTimersByTime(AGAIN_MS[0]! - 1)
    watch.ready()
    vi.advanceTimersByTime(60_000)
    expect(again).not.toHaveBeenCalled()
    expect(lost).not.toHaveBeenCalled()
  })

  it('is given up when it never loads, and not while the window is out of sight', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    vi.advanceTimersByTime(FIRST_MS * 2)
    expect(lost).not.toHaveBeenCalled()
    hidden.mockRestore()
    vi.advanceTimersByTime(FIRST_MS)
    expect(lost).toHaveBeenCalledTimes(1)
  })

  it('is seen through anew when it was moved', () => {
    watch.ready()
    putIn()
    loads()
    vi.advanceTimersByTime(AGAIN_MS[0]!)
    expect(again).toHaveBeenCalledTimes(1)
    watch.ready()
    vi.advanceTimersByTime(60_000)
    expect(lost).not.toHaveBeenCalled()
  })

  it('is watched no longer once it is taken down', () => {
    watch.stop()
    loads()
    vi.advanceTimersByTime(60_000)
    expect(again).not.toHaveBeenCalled()
    expect(lost).not.toHaveBeenCalled()
  })
})
