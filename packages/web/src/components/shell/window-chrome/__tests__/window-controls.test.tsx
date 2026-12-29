import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { startWindowChrome } from '../window-chrome-state'
import { MacosButtonsCutout, WindowControls, WindowDragStrip } from '../window-controls'
import { fakeWindow, installBridge, removeBridge } from './bridge'

const chromeCss = readFileSync(path.resolve(__dirname, '../window-chrome.css'), 'utf8')
const globalsCss = readFileSync(path.resolve(__dirname, '../../../../routes/globals.css'), 'utf8')
const chatTabsSource = readFileSync(path.resolve(__dirname, '../../../chat/chat-tabs.tsx'), 'utf8')
const tabBarSource = readFileSync(path.resolve(__dirname, '../../../chat/mobile-tab-bar.tsx'), 'utf8')
const commentBarSource = readFileSync(path.resolve(__dirname, '../../../../routes/todos/task-page/activity.tsx'), 'utf8')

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
    // 44px wide, the height of the controls' row (the top row, or below 701px the card's header).
    expect(buttons.every((button) => button.className.includes('w-11') && button.className.includes('h-[var(--window-controls-row-height)]'))).toBe(true)
    expect(group.getAttribute('class')).toMatch(/h-\[var\(--window-controls-row-height\)\]/)
  })

  it('gives every button, close included, the same slight grey lift under the pointer', async () => {
    await mount('linux')
    const buttons = screen.getAllByRole('button')
    expect(new Set(buttons.map((button) => button.className)).size).toBe(1)
    expect(buttons[0].className).toContain('[--button-bg-hover:var(--window-control-hover)]')
    expect(buttons[0].className).not.toMatch(/(?:hover|focus-visible|active):!?bg-/)
    // The focus ring is inside the button, where the window's edges don't cut it off.
    expect(buttons[0].classList.contains('focus-visible:ring-inset')).toBe(true)
    // A tint of the theme's foreground, so it lightens a dark canvas and darkens a light one.
    expect(chromeCss).toMatch(/--window-control-hover: color-mix\(in oklab, var\(--foreground\) \d%, transparent\);/)
  })

  it('keeps each glyph in the middle of its button', async () => {
    await mount('linux')
    expect(screen.getAllByRole('button').some((button) => /(?:^|\s)p[tby]-/.test(button.className))).toBe(false)
    expect(chromeCss).not.toMatch(/\[data-window-control\][^{]*\{/)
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

  it('sits in a cutout of the window canvas that carries the top-right pane\'s ring round it', async () => {
    const { container } = await mount('linux')
    const group = screen.getByRole('group', { name: 'Window controls' })
    const cutout = container.querySelector<SVGElement>('[data-window-controls-cutout]')!
    expect(group.contains(cutout)).toBe(true)
    expect(cutout.getAttribute('aria-hidden')).toBe('true')
    // Under the buttons, never in the way of a press on them.
    expect(cutout.getAttribute('class')).toMatch(/pointer-events-none/)
    expect(cutout.getAttribute('class')).toMatch(/-z-10/)
    const [fill, ring] = Array.from(cutout.querySelectorAll('path'))
    expect(fill.style.fill).toBe('var(--background)')
    expect(ring.getAttribute('fill')).toBe('none')
    expect(ring.style.stroke).toBe('var(--window-controls-cutout-ring)')
    // The gutter before the buttons moves the window; a press on a button does not reach the group's attribute.
    expect(group.getAttribute('data-tauri-drag-region')).toBe('')
    expect(Array.from(group.querySelectorAll('button')).some((button) => button.hasAttribute('data-tauri-drag-region'))).toBe(false)
  })

  it('draws the cutout to the sizes the stylesheets give the row, the buttons, the gutter and the pane corners', async () => {
    const { container } = await mount('linux')
    const px = (css: string, name: string) => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(css)?.[1])
    const row = px(chromeCss, '--window-top-row-height')
    const gutter = px(chromeCss, '--window-controls-gutter')
    const corner = px(globalsCss, '--radius-lg')
    const buttons = 3 * 44
    expect(chromeCss).toContain('--window-controls-inset-right: calc(3 * 44px)')
    expect([row, gutter, corner]).toEqual([42, 8, 16])
    const cutout = container.querySelector<SVGElement>('[data-window-controls-cutout]')!
    expect(cutout.getAttribute('width')).toBe(String(buttons + gutter + corner))
    expect(cutout.getAttribute('height')).toBe(String(row + corner))
    const [fill, ring] = Array.from(cutout.querySelectorAll('path')).map((path) => path.getAttribute('d')!)
    // The row ends at the gutter (x 16, rounded by the gutter), the pane's top is 8 down, its right edge 8 in.
    expect(fill).toBe(`M0 0H156V58H148A16 16 0 0 0 132 42H24A8 8 0 0 1 16 34V24A16 16 0 0 0 0 8Z`)
    expect(ring).toBe('M0 7.5A16.5 16.5 0 0 1 16.5 24V34A7.5 7.5 0 0 0 24 41.5H132A16.5 16.5 0 0 1 148.5 58')
  })

  it('draws a second cutout for the narrow card, as tall as the card\'s inset and the phone\'s nav bar', async () => {
    const { container } = await mount('linux')
    const narrow = container.querySelector<SVGElement>('[data-window-controls-cutout="narrow"]')!
    expect(container.querySelector('[data-window-controls-cutout="wide"]')).not.toBeNull()
    const navBar = /function MobileNavBar[\s\S]*?className="relative grid (h-\d+)/.exec(chatTabsSource)?.[1]
    expect(navBar).toBe('h-12')
    const row = Number(/--window-controls-row-height:\s*(\d+)px/.exec(chromeCss)?.[1])
    expect(row).toBe(8 + 48)
    expect(narrow.getAttribute('height')).toBe(String(row + 16))
    expect(narrow.getAttribute('viewBox')).toBe(`0 0 156 ${row + 16}`)
    const [fill, ring] = Array.from(narrow.querySelectorAll('path')).map((path) => path.getAttribute('d')!)
    // The same shape as the wide one, its row 14px deeper.
    expect(fill).toBe('M0 0H156V72H148A16 16 0 0 0 132 56H24A8 8 0 0 1 16 48V24A16 16 0 0 0 0 8Z')
    expect(ring).toBe('M0 7.5A16.5 16.5 0 0 1 16.5 24V48A7.5 7.5 0 0 0 24 55.5H132A16.5 16.5 0 0 1 148.5 72')
  })

  it('starts the narrow card 8px down on Windows and Linux, the controls in its corner, and leaves macOS its row', () => {
    const narrow = /@media \(max-width: 700\.99px\) \{([\s\S]*?)\n\}/.exec(chromeCss)![1]
    expect(narrow).toMatch(/html\[data-window-chrome\] \{[^}]*--window-card-top: 8px;/)
    expect(narrow).toMatch(/html\[data-window-chrome="custom-controls"\] \{\s*--window-controls-row-height: 56px;\s*--safe-top: var\(--window-controls-row-height\);/)
    expect(narrow).toMatch(/html\[data-window-chrome="custom-controls"\] \[data-window-controls-cutout="narrow"\] \{\s*display: block;/)
    expect(narrow).toMatch(/html\[data-window-chrome="macos-overlay"\]:not\(\[data-window-fullscreen\]\) \{\s*--safe-top: var\(--window-top-row-height\);\s*--window-card-top: var\(--window-top-row-height\);/)
    // Inside the card the header's top row stops short of the cutout; outside it, and on macOS, nothing does.
    expect(/:root \{([\s\S]*?)\n\}/.exec(chromeCss)![1]).toMatch(/--window-cutout-clear: 0px;/)
    expect(narrow).toMatch(/html\[data-window-chrome="custom-controls"\] \[data-shell="sheet"\] \{\s*--window-cutout-clear: var\(--window-controls-cutout-width\);/)
    expect(chatTabsSource).toContain('pr-[calc(0.375rem+var(--window-cutout-clear,0px))]')
    expect(chatTabsSource).toContain("top && 'pr-[var(--window-cutout-clear,0px)]'")
    expect(chatTabsSource).toContain('<MobileSessionTabsRow top={stripOnly}>')
    expect(narrow).toMatch(/html\[data-window-chrome="custom-controls"\] \[data-shell="sheet"\] \[data-chat-list-controls\] > :first-child \{\s*padding-right: var\(--window-cutout-clear\);/)
    // The nav bar runs up beside the controls, so it moves the window, as a wide pane's bar does.
    expect(/function MobileNavBar[\s\S]*?return \(\s*<div\s*\{\.\.\.dragRegionProps\(undefined, besideWindowControls\(\)\)\}/.test(chatTabsSource)).toBe(true)
    expect(chatTabsSource).toContain("return currentWindowChromeKind() === 'custom-controls'")
    // At the narrowest widths its title is not held to the centre line, which would leave it no room.
    expect(chatTabsSource).toContain('var(--nav-side-track, ${sideTrack}px) minmax(0,1fr) var(--nav-side-track, ${sideTrack}px)')
    expect(narrow).toMatch(/@media \(max-width: 519\.99px\) \{\s*html\[data-window-chrome="custom-controls"\] \[data-shell="sheet"\] \{\s*--nav-side-track: auto;/)
  })

  it('gives a narrow window\'s workspace the strip as well, and a wide one none', async () => {
    const { container } = await mount('linux')
    const pairing = container.querySelector('[data-window-drag-strip]')!
    expect(pairing.getAttribute('class')).not.toMatch(/lg:hidden/)
    expect(pairing.getAttribute('class')).toMatch(/z-\[1\]/)
    const narrow = render(<WindowDragStrip narrowOnly />).container.querySelector('[data-window-drag-strip]')!
    expect(narrow.getAttribute('class')).toMatch(/lg:hidden/)
    expect(narrow.getAttribute('data-tauri-drag-region')).toBe('')
    // Below 701px it covers the canvas above the card; above 701px the wide cutout shows.
    expect(narrow.getAttribute('class')).toMatch(/h-\[var\(--window-card-top\)\]/)
    expect(pairing.getAttribute('class')).toMatch(/h-\[var\(--window-top-row-height\)\]/)
    expect(chromeCss).toMatch(/@media \(min-width: 701px\) \{[^@]*\[data-window-controls-cutout="wide"\] \{\s*display: block;/)
  })

  it('draws the narrow window\'s workspace as a card, and keeps the bars fixed to the window\'s bottom on it', () => {
    const narrow = /@media \(max-width: 700\.99px\) \{([\s\S]*?)\n\}/.exec(chromeCss)![1]
    expect(narrow).toMatch(/html\[data-window-chrome\] \[data-shell="sheet"\] \{[^}]*--safe-top: 0px;[^}]*border-radius: var\(--window-card-radius\);/)
    // A browser and a phone have no card: their bars stay on the screen's edges.
    expect(/:root \{([\s\S]*?)\n\}/.exec(chromeCss)![1]).toMatch(/--window-card-inset: 0px;\s*--window-card-radius: 0px;/)
    for (const source of [tabBarSource, commentBarSource]) {
      expect(source).toContain('fixed inset-x-[var(--window-card-inset)] bottom-[var(--window-card-inset)]')
      expect(source).toContain('rounded-b-[var(--window-card-radius)]')
    }
  })

  it('lays the narrow strip over the phone headers that paint the row, and under dialogs and sheets', async () => {
    await mount('windows')
    const narrow = render(<WindowDragStrip narrowOnly />).container.querySelector('[data-window-drag-strip]')!
    const z = Number(/(?:^|\s)z-\[(\d+)\]/.exec(narrow.getAttribute('class') ?? '')?.[1])
    // The phone header that paints the row (chat-tabs.tsx) and the chrome band end at 40; dialogs start at 50.
    const header = /data-chat-mobile-header[\s\S]{0,400}?\bz-(\d+)\b/.exec(chatTabsSource)
    expect(header).not.toBeNull()
    expect(z).toBeGreaterThan(Number(header![1]))
    expect(z).toBeGreaterThan(40)
    expect(z).toBeLessThan(50)
  })

  it('notches the macOS buttons out of the first pane on wide windows, while the buttons are drawn', async () => {
    installBridge('macos', fakeWindow().controls)
    stop = startWindowChrome()
    const view = render(<MacosButtonsCutout />)
    await flush()
    const cutout = view.container.querySelector('[data-window-buttons-cutout]')!
    expect(cutout).not.toBeNull()
    // Wide windows only (the phone layout gives the buttons a row of their own), and never in the way of a press.
    expect(cutout.getAttribute('class')).toMatch(/\bhidden\b.*\blg:block\b/)
    expect(cutout.getAttribute('class')).toMatch(/pointer-events-none/)
  })

  it('draws no macOS cutout in native fullscreen, where the buttons are gone, nor on Windows or Linux', async () => {
    installBridge('macos', fakeWindow({ maximized: false, fullscreen: true }).controls)
    stop = startWindowChrome()
    const fullscreen = render(<MacosButtonsCutout />)
    await flush()
    expect(fullscreen.container.querySelector('[data-window-buttons-cutout]')).toBeNull()
    stop?.(); removeBridge()
    installBridge('linux', fakeWindow().controls)
    stop = startWindowChrome()
    const linux = render(<MacosButtonsCutout />)
    await flush()
    expect(linux.container.querySelector('[data-window-buttons-cutout]')).toBeNull()
  })

  it('gives a narrow macOS window the strip too, over the row it keeps clear of the native buttons', async () => {
    await mount('macos')
    const narrow = render(<WindowDragStrip narrowOnly />).container.querySelector('[data-window-drag-strip]')!
    expect(narrow.getAttribute('class')).toMatch(/lg:hidden/)
    expect(narrow.getAttribute('data-tauri-drag-region')).toBe('')
  })

  it('leaves a narrow macOS window in native fullscreen no strip: its headers start at the top again', async () => {
    await mount('macos', fakeWindow({ maximized: false, fullscreen: true }))
    expect(render(<WindowDragStrip narrowOnly />).container.querySelector('[data-window-drag-strip]')).toBeNull()
    expect(render(<WindowDragStrip />).container.querySelector('[data-window-drag-strip]')).not.toBeNull()
  })
})
