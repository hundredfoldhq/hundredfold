import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startWindowChrome } from '../window-chrome-state'
import { fakeWindow, installBridge, removeBridge } from './bridge'

const press = (init: KeyboardEventInit & { key: string }, target: EventTarget = document.body) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

describe('the menu keys the page answers where the native menu bar is hidden', () => {
  let stop: (() => void) | undefined
  const reload = vi.fn()
  beforeEach(() => {
    reload.mockClear()
    vi.stubGlobal('location', { ...window.location, reload })
  })
  afterEach(() => {
    stop?.()
    stop = undefined
    removeBridge()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  const start = (platform: 'linux' | 'windows' | 'macos' | 'android') => {
    const window_ = fakeWindow()
    installBridge(platform, window_.controls)
    stop = startWindowChrome()
    return window_
  }

  it('reloads on Ctrl+R and Ctrl+Shift+R', () => {
    start('linux')
    expect(press({ key: 'r', ctrlKey: true }).defaultPrevented).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    press({ key: 'R', ctrlKey: true, shiftKey: true })
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('closes the window on Ctrl+Shift+W through the shell, and Ctrl+W alone stays the tab shortcut', () => {
    const window_ = start('windows')
    press({ key: 'w', ctrlKey: true })
    expect(window_.controls.close).not.toHaveBeenCalled()
    press({ key: 'W', ctrlKey: true, shiftKey: true })
    expect(window_.controls.close).toHaveBeenCalledTimes(1)
  })

  it('leaves Ctrl+R to the terminal while it has focus, but Ctrl+Shift+R still reloads there', () => {
    start('linux')
    const terminal = document.createElement('div')
    terminal.className = 'xterm'
    const input = document.createElement('textarea')
    terminal.append(input)
    document.body.append(terminal)
    input.focus()
    expect(press({ key: 'r', ctrlKey: true }, input).defaultPrevented).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    press({ key: 'r', ctrlKey: true, shiftKey: true }, input)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('ignores other chords, and a key something else already handled', () => {
    start('linux')
    press({ key: 'r' })
    press({ key: 'r', metaKey: true })
    press({ key: 'r', ctrlKey: true, metaKey: true })
    press({ key: 'r', ctrlKey: true, altKey: true })
    press({ key: 'q', ctrlKey: true })
    const handled = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true })
    document.addEventListener('keydown', (event) => event.preventDefault(), { once: true, capture: true })
    document.body.dispatchEvent(handled)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does nothing on macOS, which keeps its native menu, or without a desktop shell', () => {
    start('macos')
    press({ key: 'r', ctrlKey: true })
    stop?.()
    removeBridge()
    stop = startWindowChrome()
    press({ key: 'r', ctrlKey: true })
    expect(reload).not.toHaveBeenCalled()
  })

  it('stops answering once the chrome is stopped', () => {
    start('linux')
    stop?.()
    stop = undefined
    press({ key: 'r', ctrlKey: true })
    expect(reload).not.toHaveBeenCalled()
  })
  it('keeps reloading after React is gone: the listener lives on the window, not in the tree', async () => {
    start('linux')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const Boom = () => { throw new Error('render failed') }
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onError = (event: ErrorEvent) => event.preventDefault()
    window.addEventListener('error', onError)
    // An uncaught render error, with no boundary, unmounts the whole tree (as the app's "too many updates" error does).
    try { await act(async () => { root.render(createElement(Boom)) }) } catch { /* the render error, as expected */ }
    try { await act(async () => { root.unmount() }) } catch { /* already unmounted */ }
    window.removeEventListener('error', onError)
    quiet.mockRestore()
    expect(host.childElementCount).toBe(0)
    press({ key: 'r', ctrlKey: true })
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
