import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startWindowChrome } from '@/components/shell/window-chrome/window-chrome-state'
import { fakeWindow, installBridge, removeBridge } from '@/components/shell/window-chrome/__tests__/bridge'
import { moveHandle } from '../layout/split-layout'
import { SidebarResizeHandle } from '../sidebar-resize-handle'
import {
  clampSidebarWidth,
  collapsesSidebar,
  COLLAPSE_SIDEBAR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  loadSidebarWidth,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  rawWidthFromSizes,
  resolveSidebarWidth,
  SIDEBAR_WIDTH_STORAGE_KEY,
  sidebarHandle,
  sidebarWidthBounds,
} from '../sidebar-width'
import { useSidebarWidth } from '../use-sidebar-width'

describe('sidebar width bounds beside the macOS window buttons', () => {
  let stop: (() => void) | undefined
  afterEach(() => { stop?.(); stop = undefined; removeBridge() })
  const startOn = (platform: 'macos' | 'windows', window_ = fakeWindow()) => {
    installBridge(platform, window_.controls)
    stop = startWindowChrome()
    return window_
  }

  it('charges the rail at the width it is drawn, 16px wider on macOS', () => {
    const plain = sidebarWidthBounds(900).max
    startOn('macos')
    expect(sidebarWidthBounds(900).max).toBe(plain - 16)
    expect(sidebarHandle(280, 900, 600).extent).toBe(900 - 72)
    stop?.(); removeBridge()
    startOn('windows')
    expect(sidebarWidthBounds(900).max).toBe(plain)
  })

  it('goes back to the plain rail in native fullscreen, where the buttons are gone', async () => {
    const window_ = startOn('macos')
    window_.resizeTo({ maximized: false, fullscreen: true })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(sidebarWidthBounds(900).max).toBe(900 - 56 - 420)
  })
})

describe('sidebar width bounds', () => {
  it('holds the configured range in a wide window', () => {
    expect(sidebarWidthBounds(1600)).toEqual({ min: MIN_SIDEBAR_WIDTH, max: MAX_SIDEBAR_WIDTH })
  })

  it('shrinks the maximum to leave the thread its floor, never below the minimum', () => {
    expect(sidebarWidthBounds(1024).max).toBe(MAX_SIDEBAR_WIDTH)
    expect(sidebarWidthBounds(900).max).toBe(900 - 56 - 420)
    expect(sidebarWidthBounds(600)).toEqual({ min: MIN_SIDEBAR_WIDTH, max: MIN_SIDEBAR_WIDTH })
  })

  it('clamps a width into the range and falls back to the default for garbage', () => {
    expect(clampSidebarWidth(50, 1600)).toBe(MIN_SIDEBAR_WIDTH)
    expect(clampSidebarWidth(9000, 1600)).toBe(MAX_SIDEBAR_WIDTH)
    expect(clampSidebarWidth(301.6, 1600)).toBe(302)
    expect(clampSidebarWidth(Number.NaN, 1600)).toBe(DEFAULT_SIDEBAR_WIDTH)
  })
})

describe('sidebar handle model', () => {
  it('resolves a drag through moveHandle: open widths clamp at the ends, far left collapses', () => {
    const viewport = 1600
    const handle = sidebarHandle(300, viewport, 900)
    const resolveBy = (pixels: number) => resolveSidebarWidth(
      rawWidthFromSizes(moveHandle(handle.sizes, 0, pixels / handle.extent, handle.minimums), viewport),
      viewport,
    )

    expect(resolveBy(40)).toEqual({ collapsed: false, width: 340 })
    expect(resolveBy(5000)).toEqual({ collapsed: false, width: MAX_SIDEBAR_WIDTH })
    expect(resolveBy(-1000)).toEqual({ collapsed: true })
  })

  it('places the handle on the list\'s right edge', () => {
    expect(sidebarHandle(320, 1600, 900).rect).toEqual({ left: 320, top: 0, width: 0, height: 900 })
  })

  it('lets the drag run below the open minimum, into the collapse zone', () => {
    const viewport = 1600
    const handle = sidebarHandle(MIN_SIDEBAR_WIDTH, viewport, 900)
    const rawBy = (pixels: number) => rawWidthFromSizes(moveHandle(handle.sizes, 0, pixels / handle.extent, handle.minimums), viewport)

    expect(rawBy(-1000)).toBe(0)
    expect(rawBy(-50)).toBe(MIN_SIDEBAR_WIDTH - 50)
    expect(rawBy(40)).toBe(MIN_SIDEBAR_WIDTH + 40)
    // A drag taken past the floor resolves as a collapse, not a narrower open width.
    expect(resolveSidebarWidth(rawBy(-1000), viewport)).toEqual({ collapsed: true })
  })
})

describe('collapse threshold', () => {
  it('treats a width at or below the threshold as a collapse, and keeps non-finite values out of it', () => {
    expect(collapsesSidebar(COLLAPSE_SIDEBAR_WIDTH)).toBe(true)
    expect(collapsesSidebar(COLLAPSE_SIDEBAR_WIDTH + 1)).toBe(false)
    expect(collapsesSidebar(0)).toBe(true)
    expect(collapsesSidebar(Number.NaN)).toBe(false)
  })

  it('resolves above the threshold to an open width clamped to the range, and the snap zone up to the minimum', () => {
    expect(resolveSidebarWidth(COLLAPSE_SIDEBAR_WIDTH, 1600)).toEqual({ collapsed: true })
    expect(resolveSidebarWidth(60, 1600)).toEqual({ collapsed: true })
    // The 120..MIN_SIDEBAR_WIDTH band snaps up, so the not-quite-wide-enough value never persists.
    expect(resolveSidebarWidth(COLLAPSE_SIDEBAR_WIDTH + 1, 1600)).toEqual({ collapsed: false, width: MIN_SIDEBAR_WIDTH })
    expect(resolveSidebarWidth(200, 1600)).toEqual({ collapsed: false, width: 200 })
    expect(resolveSidebarWidth(2000, 1600)).toEqual({ collapsed: false, width: MAX_SIDEBAR_WIDTH })
  })
})

describe('stored width', () => {
  beforeEach(() => localStorage.clear())

  it('ignores missing and implausible values', () => {
    expect(loadSidebarWidth()).toBeNull()
    for (const junk of ['abc', '-5', '0', '']) {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, junk)
      expect(loadSidebarWidth()).toBeNull()
    }
  })

  it('starts from the saved width, persists a commit, and forgets it on reset', () => {
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '360')
    const { result } = renderHook(() => useSidebarWidth(1600))
    expect(result.current.width).toBe(360)

    act(() => result.current.drag(400))
    expect(result.current.width).toBe(400)
    expect(result.current.dragging).toBe(true)
    expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('360')

    act(() => result.current.commit(410))
    expect(result.current.dragging).toBe(false)
    expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('410')

    act(() => result.current.reset())
    expect(result.current.width).toBe(DEFAULT_SIDEBAR_WIDTH)
    expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull()
  })

  it('cancel drops the preview without saving', () => {
    const { result } = renderHook(() => useSidebarWidth(1600))
    act(() => result.current.drag(450))
    act(() => result.current.cancel())
    expect(result.current.width).toBe(DEFAULT_SIDEBAR_WIDTH)
    expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull()
  })

  it('shows a saved width clamped to a narrow window without rewriting it', () => {
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '480')
    const { result, rerender } = renderHook(({ width }) => useSidebarWidth(width), { initialProps: { width: 900 } })
    expect(result.current.width).toBe(900 - 56 - 420)
    rerender({ width: 1600 })
    expect(result.current.width).toBe(480)
    expect(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('480')
  })
})

describe('SidebarResizeHandle', () => {
  it('is a labelled separator that commits keyboard steps and resets on double-click', () => {
    const callbacks = { onDrag: vi.fn(), onCommit: vi.fn(), onCancel: vi.fn(), onReset: vi.fn() }
    render(<SidebarResizeHandle width={280} viewport={{ width: 1600, height: 900 }} {...callbacks} />)
    const separator = screen.getByRole('separator', { name: 'Resize chat list' })

    fireEvent.keyDown(separator, { key: 'ArrowRight' })
    expect(callbacks.onCommit).toHaveBeenCalledWith(expect.closeTo(296, 3))
    fireEvent.keyDown(separator, { key: 'End' })
    expect(callbacks.onCommit).toHaveBeenLastCalledWith(expect.closeTo(MAX_SIDEBAR_WIDTH, 3))
    fireEvent.doubleClick(separator)
    expect(callbacks.onReset).toHaveBeenCalledOnce()
  })
})
