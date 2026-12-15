import { act } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { MACOS_CONTROLS_INSET_LEFT, startWindowChrome, windowControlsInsetLeft } from '../window-chrome-state'
import { fakeWindow, installBridge, removeBridge } from './bridge'

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('the window state the stylesheet keys on', () => {
  let stop: (() => void) | undefined
  afterEach(() => { stop?.(); stop = undefined; removeBridge() })

  it('keeps clear of the macOS buttons only while they are drawn', async () => {
    const window_ = fakeWindow()
    installBridge('macos', window_.controls)
    expect(windowControlsInsetLeft()).toBe(0)
    stop = startWindowChrome()
    expect(windowControlsInsetLeft()).toBe(MACOS_CONTROLS_INSET_LEFT)
    window_.resizeTo({ maximized: false, fullscreen: true })
    await flush()
    expect(windowControlsInsetLeft()).toBe(0)
    stop?.(); removeBridge()
    installBridge('linux', fakeWindow().controls)
    stop = startWindowChrome()
    expect(windowControlsInsetLeft()).toBe(0)
  })

  it('has the stylesheet reserve the same inset the layout maths charge', () => {
    const css = readFileSync(path.resolve(__dirname, '../window-chrome.css'), 'utf8')
    const [, buttonsEnd, gutter] = /--window-controls-inset-left:\s*calc\(\s*(\d+)px\s*\+\s*(\d+)px\s*\)/.exec(css) ?? []
    expect(Number(buttonsEnd) + Number(gutter)).toBe(MACOS_CONTROLS_INSET_LEFT)
  })

  it('marks the document with the kind at once, before the shell has answered', () => {
    installBridge('windows', fakeWindow().controls)
    stop = startWindowChrome()
    expect(document.documentElement.dataset.windowChrome).toBe('custom-controls')
    expect(document.documentElement.dataset.windowMaximized).toBeUndefined()
  })

  it('follows the real maximised and fullscreen state, not a guess from a click', async () => {
    const window_ = fakeWindow()
    installBridge('macos', window_.controls)
    stop = startWindowChrome()
    await flush()
    expect(document.documentElement.dataset.windowChrome).toBe('macos-overlay')
    expect('windowFullscreen' in document.documentElement.dataset).toBe(false)

    window_.resizeTo({ maximized: false, fullscreen: true })
    await flush()
    // Native fullscreen hides the macOS buttons, so the stylesheet stops reserving their row.
    expect('windowFullscreen' in document.documentElement.dataset).toBe(true)

    window_.resizeTo({ maximized: true, fullscreen: false })
    await flush()
    expect('windowFullscreen' in document.documentElement.dataset).toBe(false)
    expect('windowMaximized' in document.documentElement.dataset).toBe(true)
  })

  it('stops listening and clears the document when stopped', async () => {
    const window_ = fakeWindow()
    installBridge('linux', window_.controls)
    stop = startWindowChrome()
    await flush()
    stop()
    stop = undefined
    expect(window_.unlisten).toHaveBeenCalledTimes(1)
    expect(document.documentElement.dataset.windowChrome).toBeUndefined()
  })

  it('does nothing in a browser or on a phone', () => {
    removeBridge()
    stop = startWindowChrome()
    expect(document.documentElement.dataset.windowChrome).toBeUndefined()
    installBridge('android', fakeWindow().controls)
    stop = startWindowChrome()
    expect(document.documentElement.dataset.windowChrome).toBeUndefined()
  })
})
