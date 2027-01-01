import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, fireEvent } from '@testing-library/react'
import { PIN_HOLD_MS, READER_INPUT_WINDOW_MS } from '@/hooks/scroll-cause'
import { type CapturedObserver, dist, Harness, stubScrollEnvironment } from './stick-harness'

/**
 * A scroll event is delivered after the position moved. A layout that shrank
 * (the browser pulls `scrollTop` back) and grew again before delivery reads like
 * a reader who scrolled up, and must not stop the follow.
 */

let observers: CapturedObserver[] = []
beforeEach(() => { observers = stubScrollEnvironment() })
afterEach(() => { vi.unstubAllGlobals() })

/** A scroller that clamps as a browser does, with a layout the test can change. */
function mount() {
  const view = render(<Harness messageCount={0} />)
  const el = view.getByTestId('scroller')
  const layout = { content: 1000, viewport: 200 }
  let top = 0
  const max = () => Math.max(0, layout.content - layout.viewport)
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => layout.content })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => layout.viewport })
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => (top = Math.min(top, max())),
    set: (value: number) => { top = Math.max(0, Math.min(value, max())) },
  })
  act(() => { view.rerender(<Harness messageCount={5} />) })
  fireEvent.scroll(el)
  /** Applies a layout and lets the browser clamp against it, as a forced layout does. */
  const relayout = (next: Partial<typeof layout>) => {
    Object.assign(layout, next)
    view.getByTestId('content').textContent += '.'
    return el.scrollTop
  }
  const deliver = () => act(() => { fireEvent.scroll(el) })
  /** Later growth is followed only while the hook still follows. */
  const follows = () => {
    relayout({ content: layout.content + 500 })
    act(() => { observers.forEach((o) => o.cb([], {} as ResizeObserver)) })
    return dist(el) === 0
  }
  const scrollUp = (by: number) => { el.scrollTop -= by; deliver() }
  return { view, el, relayout, deliver, follows, scrollUp }
}

describe('useStickToBottom — a move the layout made', () => {
  it('stays with the bottom when content shrinks and grows again before the event', () => {
    const { el, relayout, deliver, follows, view } = mount()
    relayout({ content: 900 })
    relayout({ content: 1100 })
    deliver()
    expect(dist(el)).toBe(0)
    expect(view.getByTestId('jump').textContent).toBe('hide')
    expect(follows()).toBe(true)
  })

  it('stays with the bottom when the viewport grows and content arrives before the event', () => {
    const { el, relayout, deliver, follows } = mount()
    relayout({ viewport: 260 })
    relayout({ content: 1040 })
    deliver()
    expect(dist(el)).toBe(0)
    expect(follows()).toBe(true)
  })

  it('stays with the bottom when every size is back where it was by the time of the event', () => {
    const { el, relayout, deliver, follows } = mount()
    relayout({ content: 958 })
    relayout({ content: 1000 })
    deliver()
    expect(dist(el)).toBe(0)
    expect(follows()).toBe(true)
  })

  it('leaves a reader who scrolls a layout that has not changed, with no input at all', () => {
    const { scrollUp, follows, view } = mount()
    scrollUp(300)
    expect(view.getByTestId('jump').textContent).toBe('show')
    expect(follows()).toBe(false)
  })
})

const finger = (clientY: number) => ({ touches: [{ clientY }] })

describe('useStickToBottom — the reader scrolls up while content is arriving', () => {
  const inputs: Array<[string, (el: HTMLElement) => void]> = [
    ['a wheel', (el) => { fireEvent.wheel(el, { deltaY: -40 }) }],
    ['a finger', (el) => { fireEvent.touchStart(el, finger(100)); fireEvent.touchMove(el, finger(140)) }],
    ['a scrollbar drag', (el) => { fireEvent.pointerDown(el) }],
    ['PageUp', () => { fireEvent.keyDown(document.body, { key: 'PageUp' }) }],
    ['Shift+Space', () => { fireEvent.keyDown(document.body, { key: ' ', shiftKey: true }) }],
    ['ArrowUp inside the transcript', (el) => { fireEvent.keyDown(el, { key: 'ArrowUp' }) }],
  ]
  it.each(inputs)('stops following for %s', (_name, input) => {
    const { el, relayout, scrollUp, follows } = mount()
    input(el)
    relayout({ content: 1040 })
    scrollUp(300)
    expect(follows()).toBe(false)
    fireEvent.pointerUp(window)
  })

  const notScrollingUp: Array<[string, (el: HTMLElement) => void]> = [
    ['a wheel turned down', (el) => { fireEvent.wheel(el, { deltaY: 40 }) }],
    ['a tap', (el) => { fireEvent.touchStart(el, finger(100)); fireEvent.touchEnd(el) }],
    ['a right button still held', (el) => { fireEvent(el, new MouseEvent('pointerdown', { bubbles: true, button: 2 })) }],
    ['a press whose release a context menu took', (el) => { fireEvent.pointerDown(el); fireEvent.contextMenu(el) }],
    ['an arrow key used by another widget', () => {
      const other = document.body.appendChild(document.createElement('button'))
      fireEvent.keyDown(other, { key: 'ArrowUp' })
      other.remove()
    }],
    ['a key something else has handled', () => {
      const taken = (event: Event) => event.preventDefault()
      document.body.addEventListener('keydown', taken)
      fireEvent.keyDown(document.body, { key: 'PageUp' })
      document.body.removeEventListener('keydown', taken)
    }],
    ['a button since released', (el) => { fireEvent.pointerDown(el); fireEvent.pointerUp(window) }],
    ['a key typed into a field', () => {
      const field = document.body.appendChild(document.createElement('textarea'))
      fireEvent.keyDown(field, { key: 'ArrowUp' })
      field.remove()
    }],
  ]
  it.each(notScrollingUp)('keeps following after %s', (_name, input) => {
    const { el, relayout, deliver, follows } = mount()
    input(el)
    relayout({ content: 900 })
    relayout({ content: 1100 })
    deliver()
    expect(follows()).toBe(true)
  })

  it('forgets a wheel once its scroll has had time to arrive', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    const { el, relayout, deliver, follows } = mount()
    fireEvent.wheel(el, { deltaY: -40 })
    now.mockReturnValue(READER_INPUT_WINDOW_MS)
    relayout({ content: 900 })
    relayout({ content: 1100 })
    deliver()
    expect(follows()).toBe(true)
    now.mockRestore()
  })
})

describe('useStickToBottom — the jump arrow while content is arriving', () => {
  it('keeps following when the reply has grown past the gap the reader left', () => {
    const { view, el, relayout, deliver, follows, scrollUp } = mount()
    el.scrollTo = vi.fn()
    fireEvent.wheel(el, { deltaY: -40 })
    scrollUp(300)
    relayout({ content: 1800 })
    fireEvent.click(view.getByTestId('btn-smooth'))
    // The first frame of the animation: closer to where it started, further from a bottom that moved.
    el.scrollTop += 50
    relayout({ content: 1900 })
    deliver()
    expect(dist(el)).toBe(0)
    expect(follows()).toBe(true)
  })

  it('keeps following when the animation is outrun by content that has since settled', () => {
    const { view, el, relayout, deliver, follows, scrollUp } = mount()
    el.scrollTo = vi.fn()
    scrollUp(300)
    fireEvent.click(view.getByTestId('btn-smooth'))
    relayout({ content: 1800 })
    el.scrollTop += 50
    deliver()
    expect(follows()).toBe(true)
  })
})

describe('useStickToBottom — content arriving as the reader starts to scroll up', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  const arrive = (content: number, relayout: (next: { content: number }) => void) => {
    relayout({ content })
    act(() => { observers.forEach((o) => o.cb([], {} as ResizeObserver)) })
  }

  it('leaves the position alone until their scroll has had time to start', () => {
    const { el, relayout, scrollUp, follows } = mount()
    const before = el.scrollTop
    fireEvent.keyDown(document.body, { key: 'PageUp' })
    arrive(1100, relayout)
    expect(el.scrollTop).toBe(before)
    scrollUp(40)
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(follows()).toBe(false)
  })

  it('catches up once the hold ends if nothing scrolled', () => {
    const { el, relayout } = mount()
    fireEvent.wheel(el, { deltaY: -40 })
    arrive(1100, relayout)
    expect(dist(el)).toBe(100)
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(dist(el)).toBe(0)
  })
})

describe('useStickToBottom — a few pixels of drift at the bottom', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
  afterEach(() => { vi.useRealTimers() })

  /** A finger or trackpad moving the view: input first, then the scroll it makes. */
  const drift = (page: ReturnType<typeof mount>, by: number) => {
    fireEvent.wheel(page.el, { deltaY: -by })
    page.scrollUp(by)
  }

  it('keeps following, and shows what arrives next', () => {
    const page = mount()
    drift(page, 3)
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(page.follows()).toBe(true)
  })

  it('keeps following when content arrives between the drift and its scroll event', () => {
    const page = mount()
    fireEvent.wheel(page.el, { deltaY: -3 })
    page.el.scrollTop -= 3
    page.relayout({ content: 1300 })
    page.deliver()
    expect(page.view.getByTestId('jump').textContent).toBe('hide')
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(dist(page.el)).toBe(0)
    expect(page.follows()).toBe(true)
  })

  it('keeps following when the drift settles back after content has arrived', () => {
    const page = mount()
    drift(page, 3)
    page.relayout({ content: 1500 })
    drift(page, 2)
    drift(page, -1)
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(page.follows()).toBe(true)
  })

  it('allows the same drift to a reader who has just scrolled back down', () => {
    const page = mount()
    drift(page, 300)
    drift(page, -270)
    drift(page, 1)
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(page.follows()).toBe(true)
  })

  it('stops following once small steps add up to a scroll', () => {
    const page = mount()
    for (let i = 0; i < 4; i++) drift(page, 3)
    act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
    expect(page.follows()).toBe(false)
  })

  it('counts each drift from the last pin, not from the ones before it', () => {
    const page = mount()
    for (let i = 0; i < 4; i++) {
      drift(page, 3)
      act(() => { vi.advanceTimersByTime(PIN_HOLD_MS) })
      expect(page.follows()).toBe(true)
    }
  })
})

describe('useStickToBottom — the jump arrow for a reader just off the bottom', () => {
  it('is offered once arriving content puts the newest out of view', () => {
    const { view, relayout, follows, scrollUp, el } = mount()
    fireEvent.wheel(el, { deltaY: -40 })
    scrollUp(30)
    expect(view.getByTestId('jump').textContent).toBe('hide')
    expect(follows()).toBe(false)
    expect(view.getByTestId('jump').textContent).toBe('show')
    relayout({ content: el.scrollTop + 200 })
    act(() => { observers.forEach((o) => o.cb([], {} as ResizeObserver)) })
    expect(view.getByTestId('jump').textContent).toBe('hide')
  })
})
