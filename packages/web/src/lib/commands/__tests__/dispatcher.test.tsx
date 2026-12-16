import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShortcutPlatform } from '@/lib/shortcut-platform'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { MENU_CHORD_MS, MENU_SHORTCUT_EVENT, resetCommandPressMemory, useCommandDispatcher, type CommandDispatcherOptions } from '../dispatcher'
import { matchesKeyStroke } from '../keys'
import { resetCommandRegistry, useRegisterCommands } from '../registry'
import type { CommandHandler, CommandId, KeyStroke } from '../types'

type Handlers = Partial<Record<CommandId, CommandHandler>>

function Harness({ handlers, options }: { handlers: Handlers; options?: CommandDispatcherOptions }) {
  useRegisterCommands(handlers)
  const hint = useCommandDispatcher(options)
  return hint ? <div role="status">{hint}</div> : null
}

function keydown(init: KeyboardEventInit & { key: string }): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
}

/** A key pressed on the window (or an element in the page), returning the event so a test can see whether it was cancelled. */
function press(key: string, init: KeyboardEventInit = {}, target: Window | Element = window): KeyboardEvent {
  const event = keydown({ key, ...init })
  act(() => { target.dispatchEvent(event) })
  return event
}

const menu = (detail: unknown) => act(() => { window.dispatchEvent(new CustomEvent(MENU_SHORTCUT_EVENT, { detail })) })
const asDesktopApp = (platform: HundredfoldNativeBridge['platform'] = 'linux') => { window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform } as HundredfoldNativeBridge }

function mount(handlers: Handlers, platform: ShortcutPlatform = 'mac', options: CommandDispatcherOptions = {}) {
  return render(<Harness handlers={handlers} options={{ platform, ...options }} />)
}

beforeEach(() => {
  resetCommandRegistry()
  resetCommandPressMemory()
})
afterEach(() => {
  delete window.__HUNDREDFOLD_NATIVE__
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('key matching', () => {
  it('runs the command of a single key, case-insensitively for letters, and cancels the key', () => {
    const run = vi.fn()
    mount({ 'new-chat': { run } })
    expect(press('n').defaultPrevented).toBe(true)
    press('N')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('does not run on the wrong key, or on a single-key command with a modifier held', () => {
    const run = vi.fn()
    mount({ 'new-chat': { run } })
    press('x')
    press('n', { metaKey: true })
    expect(run).not.toHaveBeenCalled()
  })

  it('runs a modifier command, and not without its modifier', () => {
    const run = vi.fn()
    mount({ 'toggle-sidebar': { run } })
    press('b')
    expect(run).not.toHaveBeenCalled()
    press('b', { metaKey: true })
    expect(run).toHaveBeenCalledOnce()
  })

  it('matches ? as Shift+/', () => {
    const run = vi.fn()
    mount({ 'keyboard-shortcuts': { run } })
    press('?', { shiftKey: true })
    expect(run).toHaveBeenCalledOnce()
  })

  it('leaves a command with no live handler, or a disabled one, to the browser: its key is not cancelled', () => {
    const run = vi.fn()
    mount({ 'copy-chat': { run, enabled: false } })
    expect(press('c').defaultPrevented).toBe(false)
    expect(press('n').defaultPrevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('runs the second of two commands on a key when the first is not live', () => {
    const run = vi.fn()
    // Delete and Backspace are two commands; only the second has a handler.
    mount({ 'delete-session-forward': { run } })
    press('Backspace')
    expect(run).not.toHaveBeenCalled()
    press('Delete')
    expect(run).toHaveBeenCalledOnce()
  })

  it('stops listening when it unmounts', () => {
    const run = vi.fn()
    const view = mount({ 'new-chat': { run } })
    view.unmount()
    press('n')
    expect(run).not.toHaveBeenCalled()
  })

  it('follows a command the page registers after the keys were mounted', () => {
    const run = vi.fn()
    const view = mount({})
    press('n')
    view.rerender(<Harness handlers={{ 'new-chat': { run } }} options={{ platform: 'mac' }} />)
    press('n')
    expect(run).toHaveBeenCalledOnce()
  })
})

describe('input guard', () => {
  it.each(['input', 'textarea'] as const)('blocks single-key commands while a %s is focused', (tag) => {
    const run = vi.fn()
    mount({ 'new-chat': { run } })
    document.body.appendChild(document.createElement(tag)).focus()
    press('n')
    expect(run).not.toHaveBeenCalled()
  })

  it('lets Escape, F1 and modified keys through while editing', () => {
    const escape = vi.fn()
    const f1 = vi.fn()
    const closeTab = vi.fn()
    asDesktopApp()
    mount({ 'close-overlay': { run: escape }, 'show-commands': { run: f1 }, 'close-tab': { run: closeTab } }, 'linux')
    document.body.appendChild(document.createElement('textarea')).focus()
    press('Escape')
    press('F1')
    press('w', { ctrlKey: true })
    expect(escape).toHaveBeenCalledOnce()
    expect(f1).toHaveBeenCalledOnce()
    expect(closeTab).toHaveBeenCalledOnce()
  })

  it('treats a contenteditable composer as a field, and cancels a modified key from it', () => {
    const next = vi.fn()
    const typed = vi.fn()
    asDesktopApp()
    mount({ 'next-tab-ctrl': { run: next }, 'new-chat': { run: typed } }, 'mac')
    const editor = document.body.appendChild(document.createElement('div'))
    editor.setAttribute('contenteditable', 'true')
    Object.defineProperty(editor, 'isContentEditable', { value: true })
    editor.tabIndex = 0
    editor.focus()
    expect(press('Tab', { ctrlKey: true }, editor).defaultPrevented).toBe(true)
    press('n', {}, editor)
    expect(next).toHaveBeenCalledOnce()
    expect(typed).not.toHaveBeenCalled()
  })
})

describe('modal guard', () => {
  it('lets only Escape through while a modal is open', () => {
    const closeIt = vi.fn()
    const newChat = vi.fn()
    mount({ 'new-chat': { run: newChat }, 'close-overlay': { run: closeIt } }, 'mac', { isModalOpen: true })
    press('n')
    expect(newChat).not.toHaveBeenCalled()
    press('Escape')
    expect(closeIt).toHaveBeenCalledOnce()
  })

  it('lets only an Escape menu activation through, too', () => {
    const toggle = vi.fn()
    const closeIt = vi.fn()
    asDesktopApp()
    mount({ 'toggle-sidebar': { run: toggle }, 'close-overlay': { run: closeIt } }, 'mac', { isModalOpen: true })
    menu('toggle-sidebar')
    expect(toggle).not.toHaveBeenCalled()
    menu('close-overlay')
    expect(closeIt).toHaveBeenCalledOnce()
  })
})

describe('the primary modifier is Command on a Mac and Control elsewhere', () => {
  const stroke = (key: string, ...modifiers: KeyStroke['modifiers'] & string[]): KeyStroke => ({ key, modifiers: modifiers as KeyStroke['modifiers'] })

  it('reads ⌘T as Command on macOS and refuses Ctrl+T there', () => {
    const newTab = stroke('t', 'meta')
    expect(matchesKeyStroke(keydown({ key: 't', metaKey: true }), newTab, 'mac')).toBe(true)
    expect(matchesKeyStroke(keydown({ key: 't', ctrlKey: true }), newTab, 'mac')).toBe(false)
  })

  it.each(['windows', 'linux'] as const)('reads Ctrl+T as the primary modifier on %s and refuses the logo key', (platform) => {
    const newTab = stroke('t', 'meta')
    expect(matchesKeyStroke(keydown({ key: 't', ctrlKey: true }), newTab, platform)).toBe(true)
    expect(matchesKeyStroke(keydown({ key: 't', metaKey: true }), newTab, platform)).toBe(false)
  })

  it('keeps Ctrl+Tab on the literal Control key on every platform, never Command', () => {
    const next = stroke('Tab', 'ctrl')
    for (const platform of ['mac', 'windows', 'linux'] as const) {
      expect(matchesKeyStroke(keydown({ key: 'Tab', ctrlKey: true }), next, platform)).toBe(true)
      expect(matchesKeyStroke(keydown({ key: 'Tab', metaKey: true }), next, platform)).toBe(false)
      expect(matchesKeyStroke(keydown({ key: 'Tab', ctrlKey: true, shiftKey: true }), next, platform)).toBe(false)
    }
    expect(matchesKeyStroke(keydown({ key: 'Tab', ctrlKey: true, shiftKey: true }), stroke('Tab', 'ctrl', 'shift'), 'mac')).toBe(true)
  })

  it('tells Mod+T from Mod+Shift+T', () => {
    const reopen = stroke('t', 'meta', 'shift')
    expect(matchesKeyStroke(keydown({ key: 'T', ctrlKey: true, shiftKey: true }), reopen, 'linux')).toBe(true)
    expect(matchesKeyStroke(keydown({ key: 't', ctrlKey: true }), reopen, 'linux')).toBe(false)
    expect(matchesKeyStroke(keydown({ key: 'T', ctrlKey: true, shiftKey: true }), stroke('t', 'meta'), 'linux')).toBe(false)
  })

  it('never takes AltGr (Ctrl+Alt on Windows) for a command, so a German layout can still type { and [', () => {
    const altGraph = keydown({ key: '7', ctrlKey: true, altKey: true })
    vi.spyOn(altGraph, 'getModifierState').mockImplementation((name) => name === 'AltGraph')
    expect(matchesKeyStroke(altGraph, stroke('7', 'meta', 'alt'), 'windows')).toBe(false)
    // A deliberate Ctrl+Alt (no AltGr key on the keyboard) still matches.
    expect(matchesKeyStroke(keydown({ key: '7', ctrlKey: true, altKey: true }), stroke('7', 'meta', 'alt'), 'windows')).toBe(true)
  })

  it('fires Ctrl commands on Windows through the dispatcher, with the platform pinned', () => {
    const run = vi.fn()
    mount({ 'toggle-sidebar': { run } }, 'windows')
    press('b', { ctrlKey: true })
    expect(run).toHaveBeenCalledOnce()
    press('b', { metaKey: true })
    expect(run).toHaveBeenCalledOnce()
  })

  it('detects the platform from the host when none is pinned', () => {
    const run = vi.fn()
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32')
    render(<Harness handlers={{ 'toggle-sidebar': { run } }} />)
    press('b', { ctrlKey: true })
    expect(run).toHaveBeenCalledOnce()
  })
})

describe('the desktop shell menu delivers the same command', () => {
  beforeEach(() => asDesktopApp())

  it('runs the command a menu activation names', () => {
    const run = vi.fn()
    mount({ 'new-tab': { run } })
    menu('new-tab')
    expect(run).toHaveBeenCalledOnce()
  })

  it('ignores an id it does not know, a non-string, and a disabled or unregistered command', () => {
    const run = vi.fn()
    mount({ 'new-tab': { run, enabled: false } })
    menu('new-tab')
    menu('summon-a-pony')
    menu({ id: 'new-tab' })
    menu('reopen-tab')
    expect(run).not.toHaveBeenCalled()
  })

  it('does not act twice when the key and the menu both deliver one press', () => {
    const run = vi.fn()
    mount({ 'new-tab': { run } }, 'windows')
    press('t', { ctrlKey: true })
    menu('new-tab')
    expect(run).toHaveBeenCalledOnce()
  })

  it('does not act twice for the menu first and the key second', () => {
    const run = vi.fn()
    mount({ 'new-tab': { run } }, 'windows')
    menu('new-tab')
    press('t', { ctrlKey: true })
    expect(run).toHaveBeenCalledOnce()
  })

  it('reads Mod+Shift+] and Mod+Shift+[ as a keyboard types them (the shifted brace), and as the base key', () => {
    const next = vi.fn()
    const prev = vi.fn()
    mount({ 'next-tab': { run: next }, 'prev-tab': { run: prev } }, 'linux')
    expect(press('}', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    expect(press('{', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    press(']', { ctrlKey: true, shiftKey: true })
    press('[', { ctrlKey: true, shiftKey: true })
    expect(next).toHaveBeenCalledTimes(2)
    expect(prev).toHaveBeenCalledTimes(2)
  })

  it('does not read a brace as the bracket stroke without Shift, or with another modifier', () => {
    const next = vi.fn()
    mount({ 'next-tab': { run: next } }, 'linux')
    press('}', { ctrlKey: true })
    press('}', { ctrlKey: true, shiftKey: true, altKey: true })
    press('}', { shiftKey: true })
    expect(next).not.toHaveBeenCalled()
  })

  it('never suppresses one source repeating itself (a held key walks tabs)', () => {
    const run = vi.fn()
    mount({ 'next-tab-ctrl': { run } }, 'linux')
    press('Tab', { ctrlKey: true })
    press('Tab', { ctrlKey: true })
    press('Tab', { ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('stops listening when the page unmounts', () => {
    const run = vi.fn()
    const view = mount({ 'new-tab': { run } })
    view.unmount()
    menu('new-tab')
    expect(run).not.toHaveBeenCalled()
  })
})

describe('the embedded terminal keeps its own Ctrl keys', () => {
  beforeEach(() => asDesktopApp())

  /** A focused element inside an xterm, as the terminal's hidden textarea is. */
  function focusTerminal(): HTMLElement {
    const host = document.body.appendChild(document.createElement('div'))
    host.className = 'xterm'
    const input = host.appendChild(document.createElement('textarea'))
    input.focus()
    return input
  }

  it.each(['windows', 'linux'] as const)('does not run a Ctrl-mapped command from the terminal on %s (Ctrl+B is the shell\'s)', (platform) => {
    const run = vi.fn()
    mount({ 'toggle-sidebar': { run } }, platform)
    const event = press('b', { ctrlKey: true }, focusTerminal())
    expect(run).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('still runs it from an ordinary field on Windows and Linux, and from the terminal on a Mac (Command is not a terminal key)', () => {
    const run = vi.fn()
    const linux = mount({ 'toggle-sidebar': { run } }, 'linux')
    const field = document.body.appendChild(document.createElement('textarea'))
    field.focus()
    press('b', { ctrlKey: true }, field)
    expect(run).toHaveBeenCalledOnce()
    linux.unmount()

    const macRun = vi.fn()
    mount({ 'toggle-sidebar': { run: macRun } }, 'mac')
    press('b', { metaKey: true }, focusTerminal())
    expect(macRun).toHaveBeenCalledOnce()
  })

  it('lets the desktop app\'s own keys win in the terminal, as in a browser tab strip: tabs, Quick Open, all commands', () => {
    const newTab = vi.fn()
    const quickOpen = vi.fn()
    const showCommands = vi.fn()
    mount({ 'new-tab': { run: newTab }, 'quick-open': { run: quickOpen }, 'show-commands': { run: showCommands } }, 'linux')
    const terminal = focusTerminal()
    press('t', { ctrlKey: true }, terminal)
    press('p', { ctrlKey: true }, terminal)
    press('P', { ctrlKey: true, shiftKey: true }, terminal)
    press('F1', {}, terminal)
    expect(newTab).toHaveBeenCalledOnce()
    expect(quickOpen).toHaveBeenCalledOnce()
    expect(showCommands).toHaveBeenCalledTimes(2)
  })

  it('lets the literal Ctrl+Tab through the terminal too, and a menu activation always runs', () => {
    const tab = vi.fn()
    const closeTab = vi.fn()
    mount({ 'next-tab-ctrl': { run: tab }, 'close-tab': { run: closeTab } }, 'windows')
    const terminal = focusTerminal()
    press('Tab', { ctrlKey: true }, terminal)
    expect(tab).toHaveBeenCalledOnce()
    press('w', { ctrlKey: true }, terminal)
    expect(closeTab).not.toHaveBeenCalled()
    menu('close-tab')
    expect(closeTab).toHaveBeenCalledOnce()
  })

  it('yields Mod+K to the terminal: no chord is armed from it, and the key is not cancelled', () => {
    const run = vi.fn()
    mount({ 'keyboard-shortcuts': { run } }, 'linux')
    const terminal = focusTerminal()
    const prefix = press('k', { ctrlKey: true }, terminal)
    expect(prefix.defaultPrevented).toBe(false)
    expect(screen.queryByRole('status')).toBeNull()
    press('s', { ctrlKey: true }, terminal)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('chords', () => {
  const closeAll = () => ({ 'close-all-tabs': { run: vi.fn() }, 'close-tab': { run: vi.fn() } })

  beforeEach(() => asDesktopApp())

  it('waits for the second key after the prefix, shows a hint, and runs the chord on it', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')

    const prefix = press('k', { ctrlKey: true })
    expect(prefix.defaultPrevented).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('Ctrl+K was pressed. Waiting for the second key…')
    expect(handlers['close-all-tabs'].run).not.toHaveBeenCalled()

    const second = press('w', { ctrlKey: true })
    expect(second.defaultPrevented).toBe(true)
    expect(handlers['close-all-tabs'].run).toHaveBeenCalledOnce()
    // The second key was the chord's, not Close Tab's own key.
    expect(handlers['close-tab'].run).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('writes the hint with the Mac glyphs on a Mac', () => {
    mount(closeAll(), 'mac')
    press('k', { metaKey: true })
    expect(screen.getByRole('status').textContent).toBe('⌘K was pressed. Waiting for the second key…')
  })

  it('runs the chord once, and the next Mod+W is Close Tab again', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')
    press('k', { ctrlKey: true })
    press('w', { ctrlKey: true })
    resetCommandPressMemory()
    press('w', { ctrlKey: true })
    expect(handlers['close-all-tabs'].run).toHaveBeenCalledOnce()
    expect(handlers['close-tab'].run).toHaveBeenCalledOnce()
  })

  it('cancels on an unknown second key and swallows it, so it does not type into the composer', () => {
    const handlers = { ...closeAll(), 'new-chat': { run: vi.fn() } }
    mount(handlers, 'linux')
    press('k', { ctrlKey: true })
    const unknown = press('n')
    expect(unknown.defaultPrevented).toBe(true)
    expect(handlers['new-chat'].run).not.toHaveBeenCalled()
    expect(handlers['close-all-tabs'].run).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    // And the chord is gone: a lone Mod+W is Close Tab again.
    press('w', { ctrlKey: true })
    expect(handlers['close-all-tabs'].run).not.toHaveBeenCalled()
    expect(handlers['close-tab'].run).toHaveBeenCalledOnce()
  })

  it('does not let the swallowed key reach a field that acts on it (Enter in a composer sends)', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')
    const field = document.createElement('textarea')
    const reached = vi.fn()
    field.addEventListener('keydown', reached)
    document.body.append(field)
    field.focus()
    press('k', { ctrlKey: true }, field)
    // The prefix itself bubbles to the field; what follows it must not.
    expect(reached).toHaveBeenCalledTimes(1)
    const enter = press('Enter', {}, field)
    expect(enter.defaultPrevented).toBe(true)
    expect(reached).toHaveBeenCalledTimes(1)
    // The chord is over: the next Enter is the field's again.
    press('Enter', {}, field)
    expect(reached).toHaveBeenCalledTimes(2)
  })

  it('swallows an unknown modified key too, and only that one key', () => {
    const handlers = { ...closeAll(), 'toggle-sidebar': { run: vi.fn() } }
    mount(handlers, 'linux')
    press('k', { ctrlKey: true })
    expect(press('b', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect(handlers['toggle-sidebar'].run).not.toHaveBeenCalled()
    // The chord is over: the next key is an ordinary key again.
    const next = press('x')
    expect(next.defaultPrevented).toBe(false)
  })

  it('cancels on Escape and swallows it, so a focused terminal never passes it on as an interrupt', () => {
    const handlers = closeAll()
    mount(handlers, 'mac')
    const terminal = document.createElement('div')
    terminal.className = 'xterm'
    const field = document.createElement('textarea')
    terminal.append(field)
    document.body.append(terminal)
    const reached = vi.fn()
    field.addEventListener('keydown', reached)
    field.focus()
    press('k', { metaKey: true }, field)
    expect(screen.getByRole('status')).toBeTruthy()
    reached.mockClear()
    expect(press('Escape', {}, field).defaultPrevented).toBe(true)
    expect(reached).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    // The chord is over: the next Escape is the terminal's again.
    press('Escape', {}, field)
    expect(reached).toHaveBeenCalledOnce()
    press('w', { metaKey: true }, field)
    expect(handlers['close-all-tabs'].run).not.toHaveBeenCalled()
    terminal.remove()
  })

  it('does not take the modifier going down for the second key, nor a held prefix repeating', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')
    press('k', { ctrlKey: true })
    press('Control', { ctrlKey: true })
    press('k', { ctrlKey: true, repeat: true })
    expect(screen.getByRole('status')).toBeTruthy()
    press('w', { ctrlKey: true })
    expect(handlers['close-all-tabs'].run).toHaveBeenCalledOnce()
  })

  it('does not arm when no chord command is live, so the prefix key is left alone', () => {
    mount({ 'close-tab': { run: vi.fn() } }, 'linux')
    const prefix = press('k', { ctrlKey: true })
    expect(prefix.defaultPrevented).toBe(false)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('arms from a composer, where modified keys pass, and takes the second key there', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')
    const field = document.body.appendChild(document.createElement('textarea'))
    field.focus()
    press('k', { ctrlKey: true }, field)
    press('w', { ctrlKey: true }, field)
    expect(handlers['close-all-tabs'].run).toHaveBeenCalledOnce()
  })

  it('takes the second key ahead of a field that stops it (the palette input)', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')
    const field = document.body.appendChild(document.createElement('input'))
    field.addEventListener('keydown', (event) => event.stopPropagation())
    field.focus()
    press('k', { ctrlKey: true })
    press('w', { ctrlKey: true }, field)
    expect(handlers['close-all-tabs'].run).toHaveBeenCalledOnce()
  })

  it('reads a chord whose second key is an arrow', () => {
    const left = vi.fn()
    mount({ 'focus-pane-left': { run: left }, 'focus-pane-right': { run: vi.fn() } }, 'linux')
    press('k', { ctrlKey: true })
    press('ArrowLeft', { ctrlKey: true })
    expect(left).toHaveBeenCalledOnce()
  })

  it('disarms on a click and when the window loses focus', () => {
    const handlers = closeAll()
    mount(handlers, 'linux')
    press('k', { ctrlKey: true })
    act(() => { window.dispatchEvent(new Event('pointerdown')) })
    expect(screen.queryByRole('status')).toBeNull()
    press('w', { ctrlKey: true })
    expect(handlers['close-all-tabs'].run).not.toHaveBeenCalled()

    press('k', { ctrlKey: true })
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('closes the palette before it runs the chord, when one is open', () => {
    const order: string[] = []
    const run = vi.fn(() => { order.push('chord') })
    const close = vi.fn(() => { order.push('close') })
    mount({ 'close-all-tabs': { run } }, 'linux', { palette: { isOpen: true, close } })
    press('k', { ctrlKey: true })
    press('w', { ctrlKey: true })
    expect(order).toEqual(['close', 'chord'])
  })

  it('holds the page\'s single plain keys while the palette is open: nothing runs and nothing is cancelled', () => {
    const run = vi.fn()
    mount({ 'new-chat': { run }, 'next-session': { run }, 'delete-session': { run }, 'keyboard-shortcuts': { run } }, 'linux', { palette: { isOpen: true, close: vi.fn() } })
    for (const key of ['n', 'j', 'Backspace']) expect(press(key).defaultPrevented).toBe(false)
    expect(press('?', { shiftKey: true }).defaultPrevented).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('runs them again once the palette is closed', () => {
    const run = vi.fn()
    const view = mount({ 'new-chat': { run } }, 'linux', { palette: { isOpen: true, close: vi.fn() } })
    press('n')
    view.rerender(<Harness handlers={{ 'new-chat': { run } }} options={{ platform: 'linux', palette: { isOpen: false, close: vi.fn() } }} />)
    press('n')
    expect(run).toHaveBeenCalledOnce()
  })

  it('leaves the keys the palette does not own to the page while it is open: a modified key, a function key, Escape', () => {
    const quickOpen = vi.fn()
    const commands = vi.fn()
    const closeOverlay = vi.fn()
    mount({ 'quick-open': { run: quickOpen }, 'show-commands': { run: commands }, 'close-overlay': { run: closeOverlay } }, 'linux', { palette: { isOpen: true, close: vi.fn() } })
    press('p', { ctrlKey: true })
    press('F1')
    press('Escape')
    expect(quickOpen).toHaveBeenCalledOnce()
    expect(commands).toHaveBeenCalledOnce()
    expect(closeOverlay).toHaveBeenCalledOnce()
  })

  it('leaves a closed palette alone', () => {
    const close = vi.fn()
    mount(closeAll(), 'linux', { palette: { isOpen: false, close } })
    press('k', { ctrlKey: true })
    press('w', { ctrlKey: true })
    expect(close).not.toHaveBeenCalled()
  })
})

describe('a menu event while a chord waits', () => {
  beforeEach(() => asDesktopApp('macos'))

  it('completes the chord when the menu item is the second key, and the menu\'s own action does not run', () => {
    const closeAll = vi.fn()
    const closeTab = vi.fn()
    mount({ 'close-all-tabs': { run: closeAll }, 'close-tab': { run: closeTab } }, 'mac')
    press('k', { metaKey: true })
    // macOS hands Cmd+W to the menu, never to the page as a key.
    menu('close-tab')
    expect(closeAll).toHaveBeenCalledOnce()
    expect(closeTab).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('still lets Close Tab run on its own when no chord is waiting', () => {
    const closeAll = vi.fn()
    const closeTab = vi.fn()
    mount({ 'close-all-tabs': { run: closeAll }, 'close-tab': { run: closeTab } }, 'mac')
    menu('close-tab')
    expect(closeTab).toHaveBeenCalledOnce()
    expect(closeAll).not.toHaveBeenCalled()
  })

  it('treats a menu item that ends no chord as an unknown second key: the chord is cancelled and nothing runs', () => {
    const closeAll = vi.fn()
    const newTab = vi.fn()
    mount({ 'close-all-tabs': { run: closeAll }, 'new-tab': { run: newTab } }, 'mac')
    press('k', { metaKey: true })
    menu('new-tab')
    expect(newTab).not.toHaveBeenCalled()
    expect(closeAll).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  describe('a prefix left armed', () => {
    const arm = (platform: ShortcutPlatform = 'mac') => {
      const closeAll = vi.fn()
      const closeTab = vi.fn()
      mount({ 'close-all-tabs': { run: closeAll }, 'close-tab': { run: closeTab } }, platform)
      let now = 1_000_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      press('k', platform === 'mac' ? { metaKey: true } : { ctrlKey: true })
      return { closeAll, closeTab, later: (ms: number) => { now += ms } }
    }

    it('still completes the chord from a menu event at the end of the window', () => {
      const { closeAll, closeTab, later } = arm()
      later(MENU_CHORD_MS)
      menu('close-tab')
      expect(closeAll).toHaveBeenCalledOnce()
      expect(closeTab).not.toHaveBeenCalled()
    })

    it('runs a menu event past the window as itself, drops the chord and clears the hint', () => {
      const { closeAll, closeTab, later } = arm()
      expect(screen.getByRole('status')).toBeTruthy()
      later(MENU_CHORD_MS + 1)
      menu('close-tab')
      expect(closeTab).toHaveBeenCalledOnce()
      expect(closeAll).not.toHaveBeenCalled()
      expect(screen.queryByRole('status')).toBeNull()
      // The chord is gone for the keyboard too.
      later(10)
      press('w', { metaKey: true })
      expect(closeAll).not.toHaveBeenCalled()
    })

    it('runs a menu item that is no chord\'s second key past the window, where inside it the item is spent', () => {
      const newTab = vi.fn()
      mount({ 'close-all-tabs': { run: vi.fn() }, 'new-tab': { run: newTab } }, 'mac')
      let now = 5_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      press('k', { metaKey: true })
      now += MENU_CHORD_MS + 1
      menu('new-tab')
      expect(newTab).toHaveBeenCalledOnce()
    })

    it('has no timeout for a key: the second key long after the prefix is still the chord\'s', () => {
      const { closeAll, later } = arm('windows')
      later(60_000)
      expect(screen.getByRole('status')).toBeTruthy()
      press('w', { ctrlKey: true })
      expect(closeAll).toHaveBeenCalledOnce()
    })
  })

  it('suppresses the menu\'s echo of a key that completed the chord (Windows and Linux can deliver both)', () => {
    const closeAll = vi.fn()
    const closeTab = vi.fn()
    mount({ 'close-all-tabs': { run: closeAll }, 'close-tab': { run: closeTab } }, 'windows')
    press('k', { ctrlKey: true })
    press('w', { ctrlKey: true })
    menu('close-tab')
    expect(closeAll).toHaveBeenCalledOnce()
    expect(closeTab).not.toHaveBeenCalled()
  })

  it('suppresses the key that follows a menu activation which completed the chord', () => {
    const closeAll = vi.fn()
    const closeTab = vi.fn()
    mount({ 'close-all-tabs': { run: closeAll }, 'close-tab': { run: closeTab } }, 'windows')
    press('k', { ctrlKey: true })
    menu('close-tab')
    press('w', { ctrlKey: true })
    expect(closeAll).toHaveBeenCalledOnce()
    expect(closeTab).not.toHaveBeenCalled()
  })
})

describe('Mod+K on the web', () => {
  it('opens Quick Open and arms the chord: its hint stays out of the way of the palette', () => {
    const quickOpen = vi.fn()
    mount({ 'quick-open': { run: quickOpen }, 'keyboard-shortcuts': { run: vi.fn() } }, 'linux')
    const prefix = press('k', { ctrlKey: true })
    expect(prefix.defaultPrevented).toBe(true)
    expect(quickOpen).toHaveBeenCalledOnce()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('runs a chord whose second key comes before anything is typed, closing the palette first', () => {
    const order: string[] = []
    const quickOpen = vi.fn(() => { order.push('open') })
    const shortcuts = vi.fn(() => { order.push('shortcuts') })
    const close = vi.fn(() => { order.push('close') })
    mount({ 'quick-open': { run: quickOpen }, 'keyboard-shortcuts': { run: shortcuts } }, 'linux', { palette: { isOpen: true, close } })
    press('k', { ctrlKey: true })
    press('s', { ctrlKey: true })
    expect(order).toEqual(['open', 'close', 'shortcuts'])
  })

  it('takes the second key from the palette input, which would otherwise swallow it', () => {
    const shortcuts = vi.fn()
    mount({ 'quick-open': { run: vi.fn() }, 'keyboard-shortcuts': { run: shortcuts } }, 'linux')
    const field = document.body.appendChild(document.createElement('input'))
    field.addEventListener('keydown', (event) => event.stopPropagation())
    field.focus()
    press('k', { ctrlKey: true })
    press('s', { ctrlKey: true }, field)
    expect(shortcuts).toHaveBeenCalledOnce()
  })

  it('disarms on any other key: typing goes to the palette, and the key runs nothing', () => {
    const shortcuts = vi.fn()
    const newChat = vi.fn()
    mount({ 'quick-open': { run: vi.fn() }, 'keyboard-shortcuts': { run: shortcuts }, 'new-chat': { run: newChat } }, 'linux')
    press('k', { ctrlKey: true })
    const typed = press('n')
    expect(typed.defaultPrevented).toBe(false)
    expect(newChat).not.toHaveBeenCalled()
    // The chord is gone, so Mod+S alone is nothing.
    press('s', { ctrlKey: true })
    expect(shortcuts).not.toHaveBeenCalled()
  })

  it('lets a modified key that ends no chord go on as an ordinary key, so Mod+K closes what Mod+K opened', () => {
    const quickOpen = vi.fn()
    const toggleSidebar = vi.fn()
    mount({ 'quick-open': { run: quickOpen }, 'keyboard-shortcuts': { run: vi.fn() }, 'toggle-sidebar': { run: toggleSidebar } }, 'linux')
    press('k', { ctrlKey: true })
    press('b', { ctrlKey: true })
    expect(toggleSidebar).toHaveBeenCalledOnce()
    press('k', { ctrlKey: true })
    resetCommandPressMemory()
    press('k', { ctrlKey: true })
    expect(quickOpen).toHaveBeenCalledTimes(3)
  })

  it('lets F1 through after Mod+K, to swap Quick Open for the command list', () => {
    const showCommands = vi.fn()
    mount({ 'quick-open': { run: vi.fn() }, 'keyboard-shortcuts': { run: vi.fn() }, 'show-commands': { run: showCommands } }, 'linux')
    press('k', { ctrlKey: true })
    press('F1')
    expect(showCommands).toHaveBeenCalledOnce()
  })

  it('has Mod+K Mod+W do nothing: Close All Tabs is the desktop\'s, the browser keeps Mod+W', () => {
    const closeAll = vi.fn()
    mount({ 'quick-open': { run: vi.fn() }, 'close-all-tabs': { run: closeAll } }, 'linux')
    press('k', { ctrlKey: true })
    press('w', { ctrlKey: true })
    expect(closeAll).not.toHaveBeenCalled()
  })

  it('opens Quick Open on a second Mod+K as well, which is the handler\'s to toggle', () => {
    const quickOpen = vi.fn()
    mount({ 'quick-open': { run: quickOpen } }, 'linux')
    press('k', { ctrlKey: true })
    resetCommandPressMemory()
    press('k', { ctrlKey: true })
    expect(quickOpen).toHaveBeenCalledTimes(2)
  })

  it('has F1 for all commands, the one key a browser leaves it', () => {
    const run = vi.fn()
    mount({ 'show-commands': { run } }, 'linux')
    expect(press('F1').defaultPrevented).toBe(true)
    // Mod+Shift+P is a private window in Firefox, and is not bound.
    press('P', { ctrlKey: true, shiftKey: true })
    expect(run).toHaveBeenCalledOnce()
  })
})
