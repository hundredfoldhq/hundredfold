import { fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

/**
 * A layout engine for any virtualised list, since jsdom has none.
 *
 * The virtualizer sizes the scrollport and every row from `offsetHeight`, which
 * jsdom reports as 0 — and a zero-height scrollport renders NO rows at all, so
 * without this a windowed list comes out empty rather than windowed. The
 * scrollport is VIEWPORT_H and a row is as tall as `rowHeight` says — one
 * number for every row, or a function when a test grows one of them — and each
 * row's rect is derived from the `translateY` the virtualizer itself wrote, so
 * what a test reads back is the list's own arithmetic and not a second model of it.
 *
 * The virtual block does not have to start at the scrollport's top: a header
 * padding or a row rendered above it push everything down by `blockOffset`,
 * which is the coordinate gap a list has to declare as `scrollMargin`. It reads
 * live, so a test can mount something above the block and watch what moves.
 *
 * Install it BEFORE rendering: the first measurement happens on mount.
 */

/** How tall a row is. A function when a test needs ONE row to change height
 *  after mount — media decoding into a row is the case that matters. */
export type RowHeight = number | ((row: HTMLElement) => number)

/** Which DOM the harness should drive — one virtualised surface's selectors. */
export interface VirtualLayoutTargets {
  /** Selector for the scrollport the virtualizer measures. */
  scroller: string
  /** Selector matching one rendered row. */
  row: string
  /** The attribute on that row carrying its identity. */
  rowId: string
}

export interface VirtualLayout {
  /** Distance from the scrollport's top edge to this row's top edge. */
  offsetOf: (rowId: string) => number
  /** Mounted rows, in DOM order, by their identity attribute. */
  mountedRowIds: () => string[]
  /** Those of them the reader can actually see. */
  visibleRowIds: () => string[]
  scrollTop: () => number
  scrollTo: (top: number) => void
  scrollToBottom: () => void
  /** Display-hide the scrollport the way an ancestor's `display: none` does: it reports a
   *  height of 0 and a `scrollTop` of 0, and so does every row in it. */
  hide: () => void
  /** Show it again. The browser may give the old offset back (the default) or not. */
  show: (options?: { scrollTopLost?: boolean }) => void
  release: () => void
}

/** How far below the scrollport's top the virtual block starts. */
export type BlockOffset = () => number

/** The one scroll position the spies and the scroller both read and write. */
interface ScrollState {
  top: number
  contentHeight: () => number
  /** Display-hidden: nothing in the scrollport has a box. */
  hidden: boolean
}

const domRect = (top: number, height: number): DOMRect => ({
  top, bottom: top + height, height, left: 0, right: 500, width: 500, x: 0, y: top,
  toJSON: () => ({}),
}) as DOMRect

function rowStart(host: HTMLElement): number {
  const moved = /translateY\((-?[\d.]+)px\)/.exec(host.style.transform)?.[1]
  // A list that places its rows by `top` (the calendar's Agenda: a transformed box stops `position: sticky` in Firefox) has no transform.
  return moved === undefined ? parseFloat(host.style.top) || 0 : Number(moved)
}

/** The spacer the rows are absolutely positioned inside — the one element whose
 *  children are the rows themselves. */
function isBlock(el: HTMLElement): boolean {
  return el.firstElementChild?.hasAttribute('data-index') === true
}

/** Teach jsdom the one geometry this harness models. Returns the undo. */
function installMeasurementSpies(
  rowHeight: RowHeight,
  viewportHeight: number,
  targets: VirtualLayoutTargets,
  state: ScrollState,
  blockOffset: BlockOffset,
): () => void {
  const isScroller = (el: HTMLElement) => el.matches(targets.scroller)
  const heightOf = typeof rowHeight === 'function' ? rowHeight : () => rowHeight
  const heightSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      if (state.hidden) return 0
      if (isScroller(this)) return viewportHeight
      return this.hasAttribute('data-index') ? heightOf(this) : 0
    })
  const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (state.hidden) return domRect(0, 0)
      if (isScroller(this)) return domRect(0, viewportHeight)
      const blockTop = blockOffset() - state.top
      if (isBlock(this)) return domRect(blockTop, parseFloat(this.style.height) || 0)
      const host = this.closest<HTMLElement>('[data-index]')
      return host ? domRect(blockTop + rowStart(host), heightOf(host)) : domRect(0, 0)
    })
  return () => { heightSpy.mockRestore(); rectSpy.mockRestore() }
}

/** Give one scroller the scroll position jsdom keeps at a constant zero. */
function bindScroller(
  node: HTMLDivElement,
  viewportHeight: number,
  state: ScrollState,
  blockOffset: BlockOffset,
): void {
  Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => (state.hidden ? 0 : viewportHeight) })
  // The spacer the virtualizer sizes IS the scrollable content, so reading its
  // height back — plus whatever sits above it — is what a browser would report
  // for the scroller.
  // The spacer stays in the DOM when the window has no rows to put in it (a
  // display-hidden list), so it is remembered rather than found through a row.
  let spacerEl: HTMLElement | null = null
  state.contentHeight = () => {
    const spacer = node.querySelector<HTMLElement>('[data-index]')?.parentElement ?? (spacerEl?.isConnected ? spacerEl : null)
    if (spacer) spacerEl = spacer
    return spacer ? blockOffset() + (parseFloat(spacer.style.height) || 0) : 0
  }
  Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => state.contentHeight() })
  // Browsers clamp; without it a scroll past the end would stay past the end.
  Object.defineProperty(node, 'scrollTop', {
    configurable: true,
    get: () => (state.hidden ? 0 : state.top),
    set: (next: number) => {
      if (state.hidden) return
      state.top = Math.max(0, Math.min(next, Math.max(0, state.contentHeight() - viewportHeight)))
    },
  })
  node.scrollTo = ((options: ScrollToOptions) => {
    node.scrollTop = options.top ?? 0
    fireEvent.scroll(node)
  }) as HTMLElement['scrollTo']
}

/** The three read-only questions a test asks about the mounted rows. */
function rowQueries(
  scroller: () => HTMLDivElement,
  targets: VirtualLayoutTargets,
  viewportHeight: number,
): Pick<VirtualLayout, 'offsetOf' | 'mountedRowIds' | 'visibleRowIds'> {
  const mountedRows = () => Array.from(scroller().querySelectorAll<HTMLElement>(targets.row))
  const idOf = (row: HTMLElement) => row.getAttribute(targets.rowId) ?? ''
  return {
    offsetOf: (id) => {
      const row = scroller().querySelector<HTMLElement>(`[${targets.rowId}="${id}"]`)
      if (!row) throw new Error(`row ${id} is not mounted`)
      return row.getBoundingClientRect().top
    },
    mountedRowIds: () => mountedRows().map(idOf),
    visibleRowIds: () => mountedRows()
      .filter((row) => {
        const rect = row.getBoundingClientRect()
        return rect.bottom > 0 && rect.top < viewportHeight
      })
      .map(idOf),
  }
}

/**
 * Bind the scroller the moment anything reads it, not the first time a test asks
 * for it. Opt-in (`eagerBinding`): it changes when the virtualizer first measures,
 * which a surface that renders from a layout effect does not tolerate. A test that opens the list at a saved position needs the scroll state
 * to exist during the opening commit, before it has had a chance to call into
 * the harness — the scroller is attached and written to inside that commit.
 * Reads on the prototype find the node, bind it (which shadows these with own
 * properties) and answer from there.
 */
function installEagerBinding(
  targets: VirtualLayoutTargets,
  bind: (node: HTMLDivElement) => void,
): () => void {
  const proto = Element.prototype as unknown as Record<string, unknown>
  const names = ['scrollTop', 'scrollHeight', 'clientHeight', 'scrollTo'] as const
  const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const)
  const bindIfScroller = (el: Element) => {
    if (el.matches(targets.scroller) && !Object.prototype.hasOwnProperty.call(el, 'scrollTop')) bind(el as HTMLDivElement)
  }
  for (const [name, original] of originals) {
    if (name === 'scrollTo') {
      Object.defineProperty(proto, name, {
        configurable: true,
        writable: true,
        value(this: Element, ...args: unknown[]) {
          bindIfScroller(this)
          const own = (this as unknown as Record<string, unknown>)[name]
          return typeof own === 'function' && own !== proto[name] ? (own as (...a: unknown[]) => unknown).apply(this, args) : original?.value?.apply(this, args)
        },
      })
      continue
    }
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: Element) {
        bindIfScroller(this)
        return Object.prototype.hasOwnProperty.call(this, name) ? (this as unknown as Record<string, unknown>)[name] : original?.get?.call(this)
      },
      set(this: Element, value: unknown) {
        bindIfScroller(this)
        if (Object.prototype.hasOwnProperty.call(this, name)) (this as unknown as Record<string, unknown>)[name] = value
        else original?.set?.call(this, value)
      },
    })
  }
  return () => {
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(proto, name, original)
      else delete proto[name]
    }
  }
}

export function installVirtualLayout(
  rowHeight: RowHeight,
  viewportHeight: number,
  targets: VirtualLayoutTargets,
  blockOffset: BlockOffset = () => 0,
  { eagerBinding = false }: { eagerBinding?: boolean } = {},
): VirtualLayout {
  const state: ScrollState = { top: 0, contentHeight: () => 0, hidden: false }
  const releaseSpies = installMeasurementSpies(rowHeight, viewportHeight, targets, state, blockOffset)
  const releaseBinding = eagerBinding
    ? installEagerBinding(targets, (node) => bindScroller(node, viewportHeight, state, blockOffset))
    : () => {}
  const release = () => { releaseBinding(); releaseSpies() }

  // The scroller only exists once the list has rendered, so it is bound lazily.
  let bound: HTMLDivElement | null = null
  const scroller = (): HTMLDivElement => {
    const node = document.querySelector(targets.scroller) as HTMLDivElement
    if (node !== bound) {
      bound = node
      bindScroller(node, viewportHeight, state, blockOffset)
    }
    return node
  }

  // A reader's scroll arrives with their input: a wheel, turned up unless said otherwise.
  const scrollTo = (top: number, deltaY = -100) => {
    fireEvent.wheel(scroller(), { deltaY })
    scroller().scrollTop = top
    fireEvent.scroll(scroller())
  }
  // Binding the scroller is what teaches `state` the content height, so asking
  // for it before the first `scroller()` call would answer zero.
  const contentHeight = () => {
    scroller()
    return state.contentHeight()
  }

  return {
    ...rowQueries(scroller, targets, viewportHeight),
    scrollTop: () => (state.hidden ? 0 : state.top),
    scrollTo,
    scrollToBottom: () => scrollTo(contentHeight(), 100),
    hide: () => { state.hidden = true },
    show: ({ scrollTopLost = false } = {}) => {
      state.hidden = false
      if (scrollTopLost) state.top = 0
    },
    release,
  }
}
