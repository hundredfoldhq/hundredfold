import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import type { Message } from '@/lib/conversations'
import { ChatMessages } from '../chat-messages'
import { readAnchorFromDom, type ReadAnchor } from '../transcript-virtualizer'
import { installVirtualLayout } from './virtual-layout'

/**
 * Coming back to a transcript on a phone, two ways.
 *
 * Re-picking the chat that is already open: the thread never unmounted, it was
 * display-hidden while the list showed. Everything in a hidden scroller reports
 * a size of 0, and the virtualizer used to take those zeros as measurements.
 *
 * Returning to a plain transcript after something above its rows changed height
 * (a tab strip that appeared under the header): the saved `scrollTop` is the same
 * number against content that sits lower, so the reader lands that much off.
 */

const VIEWPORT_H = 700

const messageList = (count: number): Message[] => Array.from({ length: count }, (_, k) => ({
  id: `m${k}`,
  role: 'user' as const,
  content: `message ${k}`,
  timestamp: 1_700_000_000_000 + k * 60_000,
}))

const numberOf = (el: Element) => Number((el.getAttribute('data-message-id') ?? 'm0').slice(1))
const domRect = (top: number, height: number): DOMRect => ({
  top, bottom: top + height, height, left: 0, right: 390, width: 390, x: 0, y: top, toJSON: () => ({}),
}) as DOMRect

/** A ResizeObserver the test drives: the browser reports a hide or a show through it, and nothing else does here. */
class DrivenResizeObserver {
  static live = new Set<DrivenResizeObserver>()
  private readonly targets = new Set<Element>()
  constructor(private readonly callback: ResizeObserverCallback) { DrivenResizeObserver.live.add(this) }
  observe(target: Element) { this.targets.add(target) }
  unobserve(target: Element) { this.targets.delete(target) }
  disconnect() { this.targets.clear(); DrivenResizeObserver.live.delete(this) }
  /** What the browser would deliver for one layout pass: every observer's entries are taken
   *  against the same layout before any callback runs, so a row a callback then unmounts still reports. */
  entries() {
    return [...this.targets].map((target) => {
      const rect = target.getBoundingClientRect()
      return { target, contentRect: rect, borderBoxSize: [{ inlineSize: rect.width, blockSize: rect.height }] } as unknown as ResizeObserverEntry
    })
  }
  deliver(entries: ResizeObserverEntry[]) {
    if (entries.length) this.callback(entries, this as unknown as ResizeObserver)
  }
}
const reportResizes = () => act(() => {
  const pass = [...DrivenResizeObserver.live].map((observer) => [observer, observer.entries()] as const)
  for (const [observer, entries] of pass) observer.deliver(entries)
})
/** The reader has stopped scrolling: the virtualizer takes measurements again once its scroll goes quiet. */
const quiet = () => act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 200)) })
/** The position is kept a frame after the reader's last scroll; leaving takes longer than that. */
const frames = (count = 1) => act(async () => {
  for (let i = 0; i < count; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
})

beforeEach(() => { vi.stubGlobal('ResizeObserver', DrivenResizeObserver) })
afterEach(() => { vi.unstubAllGlobals(); DrivenResizeObserver.live.clear(); vi.restoreAllMocks() })

describe('the same windowed chat picked again from the list', () => {
  const messages = messageList(120)
  /** A phone: a question is a short card, an answer runs to a screen or three. */
  /** Rows a test has made collapse to nothing while the pane is shown. */
  const collapsed = new Set<number>()
  beforeEach(() => collapsed.clear())
  const phoneHeight = (row: HTMLElement) => {
    const k = numberOf(row.querySelector('[data-message-id]') ?? row)
    if (collapsed.has(k)) return 0
    return k % 2 === 0 ? 87 : 300 + ((k * 389) % 1700)
  }
  const blockHeight = (view: { container: HTMLElement }) => Array.from(view.container.querySelectorAll<HTMLElement>('.chat-messages-scroll div'))
    .find((el) => el.style.position === 'relative' && el.style.height)!.style.height

  function readMidHistory() {
    const vp = installVirtualLayout(phoneHeight, VIEWPORT_H, undefined, { eagerBinding: true })
    const view = render(<ChatMessages messages={messages} loading={false} />)
    reportResizes()
    for (let top = vp.scrollTop(); top > 30_000; top -= 300) act(() => { vp.scrollTo(top) })
    act(() => { vp.scrollTo(30_100) })
    const rowId = vp.visibleMessageIds()[2]
    return { vp, view, rowId, y: vp.offsetOf(rowId), top: vp.scrollTop() }
  }

  it('returns to the row the reader left, at the same y', async () => {
    const { vp, rowId, y } = readMidHistory()
    await quiet()
    vp.hide(); reportResizes()
    vp.show(); reportResizes()
    act(() => { fireEvent.scroll(document.querySelector('.chat-messages-scroll')!) })
    expect(vp.mountedMessageIds()).toContain(rowId)
    expect(Math.abs(vp.offsetOf(rowId) - y)).toBeLessThanOrEqual(4)
    vp.release()
  })

  it('keeps what it had measured: the total height does not shrink to zero-height rows while hidden', async () => {
    const { vp, view } = readMidHistory()
    await quiet()
    const total = blockHeight(view)
    vp.hide(); reportResizes()
    expect(blockHeight(view)).toBe(total)
    vp.show(); reportResizes()
    expect(blockHeight(view)).toBe(total)
    vp.release()
  })

  it('still takes a row that really collapses to nothing while the pane is shown', async () => {
    const { vp, view } = readMidHistory()
    await quiet()
    const before = parseFloat(blockHeight(view))
    const row = vp.visibleMessageIds()[2]
    collapsed.add(numberOf(document.querySelector(`[data-message-id="${row}"]`)!))
    reportResizes()
    expect(parseFloat(blockHeight(view))).toBeLessThan(before)
    vp.release()
  })

  it('keeps the position from before a scroll the pane was hidden within a frame of', async () => {
    const { vp, rowId, y } = readMidHistory()
    await frames()
    await quiet()
    // A last scroll whose frame has not run yet when the pane is hidden.
    act(() => { vp.scrollTo(30_400) })
    vp.hide(); reportResizes()
    await frames(2)
    vp.show({ scrollTopLost: true }); reportResizes()
    await frames(3)
    expect(vp.mountedMessageIds()).toContain(rowId)
    expect(Math.abs(vp.offsetOf(rowId) - y)).toBeLessThanOrEqual(4)
    vp.release()
  })

  it('stops aiming when the pane is hidden again before the row has mounted', async () => {
    const { vp } = readMidHistory()
    await quiet()
    vp.hide(); reportResizes()
    vp.show({ scrollTopLost: true }); reportResizes()
    const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
    const aims = vi.fn(scroller.scrollTo.bind(scroller))
    scroller.scrollTo = aims as unknown as HTMLElement['scrollTo']
    vp.hide(); reportResizes()
    await frames(3)
    expect(aims).not.toHaveBeenCalled()
    vp.release()
  })

  it('puts the row back when the browser gave the offset up while it was hidden', async () => {
    const { vp, rowId, y } = readMidHistory()
    await quiet()
    vp.hide(); reportResizes()
    vp.show({ scrollTopLost: true }); reportResizes()
    // A windowed row is not mounted until the scroll lands, so the reveal aims again on the next frames.
    await frames(3)
    expect(vp.scrollTop()).toBeGreaterThan(0)
    expect(vp.mountedMessageIds()).toContain(rowId)
    expect(Math.abs(vp.offsetOf(rowId) - y)).toBeLessThanOrEqual(4)
    vp.release()
  })
  it('lets go of the position the moment the reader touches the scroller', async () => {
    const { vp } = readMidHistory()
    await quiet()
    vp.hide(); reportResizes()
    vp.show({ scrollTopLost: true }); reportResizes()
    const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
    act(() => { fireEvent.wheel(scroller) })
    act(() => { vp.scrollTo(500) })
    await frames(4)
    expect(vp.scrollTop()).toBe(500)
    vp.release()
  })
})

describe('a plain transcript after something above its rows changed height', () => {
  const messages = messageList(40)
  /** Mixed rows, as a transcript of questions and answers is. */
  const heightOf = (k: number) => 60 + ((k * 97) % 380)
  const BAND = 72
  const BAND_WITH_TAB_STRIP = BAND + 44

  /** What the scroller reports: rows stacked under a band that can change, no windowing. */
  function installPlainLayout(band: { px: number }) {
    const state = { top: 0, hidden: false }
    const isScroller = (el: Element) => el.classList.contains('chat-messages-scroll')
    const rowsOf = (scroller: Element) => Array.from(scroller.querySelectorAll('[data-message-id]'))
    const contentHeight = (scroller: Element) => band.px + rowsOf(scroller).reduce((sum, row) => sum + heightOf(numberOf(row)), 0)
    const maxTop = (scroller: Element) => Math.max(0, contentHeight(scroller) - VIEWPORT_H)
    const original = (name: string) => Object.getOwnPropertyDescriptor(Element.prototype, name)!
    const patched: Array<[string, PropertyDescriptor]> = []
    const patch = (name: string, own: (el: Element) => PropertyDescriptor) => {
      const base = original(name)
      patched.push([name, base])
      Object.defineProperty(Element.prototype, name, {
        configurable: true,
        get(this: Element) { return isScroller(this) ? own(this).get!.call(this) : base.get?.call(this) },
        set(this: Element, value: number) { if (isScroller(this)) own(this).set?.call(this, value); else base.set?.call(this, value) },
      })
    }
    patch('clientHeight', () => ({ get: () => (state.hidden ? 0 : VIEWPORT_H) }))
    patch('scrollHeight', (el) => ({ get: () => contentHeight(el) }))
    patch('scrollTop', (el) => ({
      get: () => (state.hidden ? 0 : state.top),
      set: (next: number) => { if (!state.hidden) state.top = Math.max(0, Math.min(next, maxTop(el))) },
    }))
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (state.hidden) return domRect(0, 0)
      if (isScroller(this)) return domRect(0, VIEWPORT_H)
      const scroller = this.closest('.chat-messages-scroll')
      if (!scroller || !this.hasAttribute('data-message-id')) return domRect(0, 0)
      let top = band.px - state.top
      for (const row of rowsOf(scroller)) {
        if (row === this) break
        top += heightOf(numberOf(row))
      }
      return domRect(top, heightOf(numberOf(this)))
    })
    return {
      scrollTo(top: number) {
        const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
        scroller.scrollTop = top
        fireEvent.scroll(scroller)
      },
      top: () => state.top,
      maxTop: () => maxTop(document.querySelector('.chat-messages-scroll')!),
      hide: () => { state.hidden = true },
      show: ({ scrollTopLost = false } = {}) => { state.hidden = false; if (scrollTopLost) state.top = 0 },
      yOf: (id: string) => document.querySelector(`[data-message-id="${id}"]`)!.getBoundingClientRect().top,
      release: () => {
        rectSpy.mockRestore()
        for (const [name, descriptor] of patched) Object.defineProperty(Element.prototype, name, descriptor)
      },
    }
  }

  /** Read to the middle, and leave with the position taken the way the route takes it. */
  function readAndLeave() {
    const band = { px: BAND }
    const layout = installPlainLayout(band)
    const view = render(<ChatMessages messages={messages} loading={false} />)
    act(() => { layout.scrollTo(2_100) })
    const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
    const anchor = readAnchorFromDom(scroller)!
    const left = { top: layout.top(), anchor, y: layout.yOf(anchor.key) }
    view.unmount()
    layout.release()
    return left
  }

  function reopen(left: { top: number; anchor: ReadAnchor | null }, withAnchor: boolean, bandPx: number) {
    const layout = installPlainLayout({ px: bandPx })
    render(
      <ChatMessages
        messages={messages}
        loading={false}
        initialScrollTop={left.top}
        initialAnchor={withAnchor ? left.anchor ?? undefined : undefined}
      />,
    )
    return layout
  }

  it('takes the row it was on as the position, not only the number', () => {
    const left = readAndLeave()
    expect(left.anchor.key).toMatch(/^m\d+$/)
    expect(left.anchor.attribute).toBe('data-message-id')
  })

  it('returns to the row the reader left when the band above it grew while they were away', () => {
    const left = readAndLeave()
    const layout = reopen(left, true, BAND_WITH_TAB_STRIP)
    expect(Math.abs(layout.yOf(left.anchor!.key) - left.y)).toBeLessThanOrEqual(4)
    layout.release()
  })

  it('would not, restoring the bare scrollTop (the defect this guards)', () => {
    const left = readAndLeave()
    const layout = reopen(left, false, BAND_WITH_TAB_STRIP)
    expect(Math.abs(layout.yOf(left.anchor!.key) - left.y)).toBeGreaterThanOrEqual(40)
    layout.release()
  })

  it('still lands exactly where it was when nothing above changed', () => {
    const left = readAndLeave()
    const layout = reopen(left, true, BAND)
    expect(layout.yOf(left.anchor!.key)).toBeCloseTo(left.y, 0)
    layout.release()
  })

  it('falls back to the number when the row is gone', () => {
    const left = readAndLeave()
    const layout = reopen({ top: left.top, anchor: { key: 'vanished', offset: 5, attribute: 'data-message-id' } }, true, BAND)
    expect(layout.top()).toBe(left.top)
    layout.release()
  })

  it('does not restore a windowed anchor into a plain transcript, which has no such row', () => {
    const left = readAndLeave()
    const layout = reopen({ top: left.top, anchor: { key: left.anchor.key, offset: 5 } }, true, BAND)
    expect(layout.top()).toBe(left.top)
    layout.release()
  })

  describe('shown again after being hidden', () => {
    async function readHidden(scrollTopLost: boolean) {
      const layout = installPlainLayout({ px: BAND })
      render(<ChatMessages messages={messages} loading={false} />)
      act(() => { layout.scrollTo(2_100) })
      reportResizes()
      await frames()
      const scroller = document.querySelector<HTMLElement>('.chat-messages-scroll')!
      const anchor = readAnchorFromDom(scroller)!
      const y = layout.yOf(anchor.key)
      layout.hide(); reportResizes()
      layout.show({ scrollTopLost }); reportResizes()
      return { layout, anchor, y }
    }

    it('puts the row back when the browser dropped the offset', async () => {
      const { layout, anchor, y } = await readHidden(true)
      expect(layout.top()).toBeGreaterThan(0)
      expect(Math.abs(layout.yOf(anchor.key) - y)).toBeLessThanOrEqual(4)
      layout.release()
    })

    it('leaves a reader who was following the bottom to the stick-to-bottom hook', async () => {
      const layout = installPlainLayout({ px: BAND })
      const view = render(<ChatMessages messages={messages} loading={false} />)
      act(() => { layout.scrollTo(100_000) })
      reportResizes()
      await frames()
      layout.hide(); reportResizes()
      // Messages arrive while the pane is hidden.
      view.rerender(<ChatMessages messages={messageList(46)} loading={false} />)
      layout.show({ scrollTopLost: true }); reportResizes()
      // Not the row they were last on: the new bottom, which is where following puts them.
      expect(layout.top()).toBe(layout.maxTop())
      expect(layout.top()).toBeGreaterThan(0)
      layout.release()
    })
  })
})
