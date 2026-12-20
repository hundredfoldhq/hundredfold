import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { startWindowChrome } from '../window-chrome-state'
import { fakeWindow, installBridge, removeBridge } from './bridge'

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

const chromeCss = readFileSync(path.resolve(__dirname, '../window-chrome.css'), 'utf8')

describe('the window state the stylesheet keys on', () => {
  let stop: (() => void) | undefined
  afterEach(() => { stop?.(); stop = undefined; removeBridge() })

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

  it('rounds the corners only where the shell leaves them to the page, and never in a window that fills the screen', async () => {
    const window_ = fakeWindow()
    installBridge('linux', { ...window_.controls, roundedCorners: true })
    stop = startWindowChrome()
    expect(document.documentElement.dataset.windowCorners).toBe('rounded')
    const rule = /([^{}]*)\{\s*clip-path: inset\(0 round var\(--window-corner-radius\)\);/.exec(chromeCss)![1].replace(/\/\*[\s\S]*?\*\//g, '').trim()
    const rounded = () => document.documentElement.matches(rule)
    await flush()
    expect(rounded()).toBe(true)
    window_.resizeTo({ maximized: true, fullscreen: false })
    await flush()
    expect(rounded()).toBe(false)
    window_.resizeTo({ maximized: false, fullscreen: true })
    await flush()
    expect(rounded()).toBe(false)
    window_.resizeTo({ maximized: false, fullscreen: false })
    await flush()
    expect(rounded()).toBe(true)
    // Out of maximised: rounded with the resize itself, before the shell says so and before a frame can fill the corners.
    window_.resizeTo({ maximized: true, fullscreen: false })
    await flush()
    expect(rounded()).toBe(false)
    window.dispatchEvent(new Event('resize'))
    expect(rounded()).toBe(true)
    // Still maximised after all (the page heard of the resize after the shell had answered): square again.
    await flush()
    expect(rounded()).toBe(false)
    stop()
    // macOS and Windows round their own windows, and a Linux screen with no compositor cannot show a clear corner.
    installBridge('windows', { ...window_.controls, roundedCorners: false })
    stop = startWindowChrome()
    expect(document.documentElement.dataset.windowCorners).toBeUndefined()
  })

  it('squares the corners of a snapped window, and keeps them square while it is resized there', async () => {
    const window_ = fakeWindow()
    const root = document.documentElement
    // The shell marks the document, then has the page look again (linux_snap.rs).
    const snap = (snapped: boolean) => { root.toggleAttribute('data-window-snapped', snapped); window.dispatchEvent(new Event('resize')) }
    installBridge('linux', { ...window_.controls, roundedCorners: true })
    stop = startWindowChrome()
    await flush()
    expect(root.dataset.windowCorners).toBe('rounded')
    snap(true)
    expect(root.dataset.windowCorners).toBe('square')
    await flush()
    expect(root.dataset.windowCorners).toBe('square')
    window.dispatchEvent(new Event('resize'))
    expect(root.dataset.windowCorners).toBe('square')
    await flush()
    // Released: rounded at once, ahead of the size the window then takes.
    snap(false)
    expect(root.dataset.windowCorners).toBe('rounded')
    await flush()
    expect(root.dataset.windowCorners).toBe('rounded')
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
