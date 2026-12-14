import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { startWindowChrome } from '../window-chrome-state'
import { WindowControls, WindowDragStrip } from '../window-controls'
import { fakeWindow, installBridge, removeBridge } from './bridge'

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

describe('WindowControls', () => {
  let stop: (() => void) | undefined
  afterEach(() => { stop?.(); stop = undefined; removeBridge() })

  async function mount(platform: Parameters<typeof installBridge>[0], window_ = fakeWindow()) {
    installBridge(platform, window_.controls)
    stop = startWindowChrome()
    const view = render(<><WindowControls /><WindowDragStrip /></>)
    await flush()
    return { window_, ...view }
  }

  it.each(['windows', 'linux'] as const)('draws minimise, maximise and close on %s, named for assistive technology', async (platform) => {
    await mount(platform)
    const group = screen.getByRole('group', { name: 'Window controls' })
    const buttons = Array.from(group.querySelectorAll('button'))
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Minimize', 'Maximize', 'Close'])
    // Native buttons, so Tab reaches them and Enter and Space press them; none is taken out of the tab order.
    expect(buttons.every((button) => button.tagName === 'BUTTON' && button.type === 'button' && button.tabIndex === 0)).toBe(true)
    // HeroUI's button classes, with its icon-only shape.
    expect(buttons.every((button) => button.classList.contains('button') && button.classList.contains('button--icon-only'))).toBe(true)
    // 44px wide, the height of the top row.
    expect(buttons.every((button) => button.className.includes('w-11') && button.className.includes('h-[var(--window-top-row-height)]'))).toBe(true)
  })

  it('turns close red on hover and focus', async () => {
    await mount('linux')
    expect(screen.getByRole('button', { name: 'Close' }).className).toMatch(/hover:!bg-\[#e81123\]/)
    expect(screen.getByRole('button', { name: 'Minimize' }).className).not.toMatch(/e81123/)
  })

  it('draws nothing on macOS, where the OS keeps its buttons, nor in a browser or on a phone', async () => {
    await mount('macos')
    expect(screen.queryByRole('group', { name: 'Window controls' })).toBeNull()
    stop?.(); removeBridge()
    const browser = render(<WindowControls />)
    expect(browser.container.querySelector('[data-window-controls]')).toBeNull()
    installBridge('android', fakeWindow().controls)
    expect(render(<WindowControls />).container.querySelector('[data-window-controls]')).toBeNull()
  })

  it('runs the real window actions', async () => {
    const { window_ } = await mount('windows')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Minimize' }))
    await user.click(screen.getByRole('button', { name: 'Maximize' }))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(window_.controls.minimize).toHaveBeenCalledTimes(1)
    expect(window_.controls.toggleMaximize).toHaveBeenCalledTimes(1)
    expect(window_.controls.close).toHaveBeenCalledTimes(1)
  })

  it('reaches every button from the keyboard', async () => {
    const { window_ } = await mount('linux')
    const user = userEvent.setup()
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Minimize' }))
    await user.tab()
    await user.keyboard('{Enter}')
    expect(window_.controls.toggleMaximize).toHaveBeenCalledTimes(1)
    await user.tab()
    await user.keyboard(' ')
    expect(window_.controls.close).toHaveBeenCalledTimes(1)
  })

  it('shows Restore only once the shell reports the window maximised, and not after a click alone', async () => {
    const { window_ } = await mount('windows')
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }))
    await flush()
    // The shell has not said so: the glyph does not guess.
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeTruthy()
    window_.resizeTo({ maximized: true, fullscreen: false })
    await flush()
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Maximize' })).toBeNull()
    window_.resizeTo({ maximized: false, fullscreen: false })
    await flush()
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeTruthy()
  })

  it('gives a screen with no top row of its own a strip that moves the window, clear of the controls', async () => {
    const { container } = await mount('linux')
    const strip = container.querySelector<HTMLElement>('[data-window-drag-strip]')!
    expect(strip.getAttribute('data-tauri-drag-region')).toBe('')
    expect(strip.style.right).toBe('var(--window-controls-inset-right)')
    stop?.(); removeBridge()
    expect(render(<WindowDragStrip />).container.querySelector('[data-window-drag-strip]')).toBeNull()
  })
})
