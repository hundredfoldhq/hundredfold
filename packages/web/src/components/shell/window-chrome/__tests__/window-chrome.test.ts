import { afterEach, describe, expect, it } from 'vitest'
import { currentWindowChromeKind, dragRegionProps, windowChromeKind } from '../window-chrome'
import { fakeWindow, installBridge, removeBridge } from './bridge'

const controls = fakeWindow().controls

describe('which window controls render on which platform', () => {
  it.each([
    ['macos', 'macos-overlay'],
    ['windows', 'custom-controls'],
    ['linux', 'custom-controls'],
    ['ios', null],
    ['android', null],
  ] as const)('%s shell → %s', (platform, kind) => {
    expect(windowChromeKind({ runtime: 'tauri', platform, windowControls: controls })).toBe(kind)
  })

  it('draws nothing in a browser, an installed web app, or a shell that predates the controls', () => {
    expect(windowChromeKind(undefined)).toBeNull()
    // A shell that has no window controls still has its OS title bar: the page must not draw a second one.
    expect(windowChromeKind({ runtime: 'tauri', platform: 'linux' })).toBeNull()
    expect(windowChromeKind({ runtime: 'tauri', platform: 'macos' })).toBeNull()
    // A shell too old to name its OS, whatever it offers.
    expect(windowChromeKind({ runtime: 'tauri', windowControls: controls })).toBeNull()
  })
})

describe('the drag region attribute', () => {
  afterEach(removeBridge)

  it('is emitted only where the page draws the window title bar', () => {
    expect(dragRegionProps('custom-controls')).toEqual({ 'data-tauri-drag-region': '' })
    expect(dragRegionProps('macos-overlay')).toEqual({ 'data-tauri-drag-region': '' })
    expect(dragRegionProps(null)).toEqual({})
  })

  it('follows the bridge the document runs under', () => {
    removeBridge()
    expect(dragRegionProps()).toEqual({})
    installBridge('linux', controls)
    expect(currentWindowChromeKind()).toBe('custom-controls')
    expect(dragRegionProps()).toEqual({ 'data-tauri-drag-region': '' })
    installBridge('ios', controls)
    expect(dragRegionProps()).toEqual({})
  })
})
