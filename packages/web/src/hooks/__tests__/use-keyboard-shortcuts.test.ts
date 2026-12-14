import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useKeyboardShortcuts, matchesShortcut, resetShortcutPressMemory, MENU_SHORTCUT_EVENT, type ShortcutDef } from '../use-keyboard-shortcuts'

function fireKey(key: string, opts: Partial<KeyboardEventInit> = {}) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts }))
}

// Every test below that does not say otherwise runs on a Mac: ⌘ is its primary modifier.
beforeEach(() => {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel')
  resetShortcutPressMemory()
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('useKeyboardShortcuts', () => {
  describe('key matching', () => {
    it('fires action for matching single key', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('n')
      expect(action).toHaveBeenCalledOnce()
    })

    it('does not fire when wrong key pressed', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('x')
      expect(action).not.toHaveBeenCalled()
    })

    it('matches case-insensitively for letters', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('N')
      expect(action).toHaveBeenCalledOnce()
    })

    it('fires action for modifier shortcut', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'w', modifiers: ['meta'], category: 'Actions', description: 'Close tab', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('w', { metaKey: true })
      expect(action).toHaveBeenCalledOnce()
    })

    it('does not fire modifier shortcut without modifier', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'w', modifiers: ['meta'], category: 'Actions', description: 'Close tab', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('w')
      expect(action).not.toHaveBeenCalled()
    })

    it('does not fire single-key shortcut when modifier is held', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('n', { metaKey: true })
      expect(action).not.toHaveBeenCalled()
    })

    it('matches ? key (shift+/ produces ?)', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: '?', category: 'Help', description: 'Help', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('?', { shiftKey: true })
      expect(action).toHaveBeenCalledOnce()
    })

    it('skips disabled shortcuts', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action, enabled: false },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))
      fireKey('n')
      expect(action).not.toHaveBeenCalled()
    })
  })

  describe('input guard', () => {
    afterEach(() => {
      document.body.innerHTML = ''
    })

    it('blocks single-key shortcuts when input is focused', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))

      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()

      fireKey('n')
      expect(action).not.toHaveBeenCalled()
    })

    it('blocks single-key shortcuts when textarea is focused', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))

      const textarea = document.createElement('textarea')
      document.body.appendChild(textarea)
      textarea.focus()

      fireKey('n')
      expect(action).not.toHaveBeenCalled()
    })

    it('allows modifier shortcuts when input is focused', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'w', modifiers: ['meta'], category: 'Actions', description: 'Close tab', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))

      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()

      fireKey('w', { metaKey: true })
      expect(action).toHaveBeenCalledOnce()
    })

    it('allows Escape when input is focused', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'Escape', category: 'Navigation', description: 'Close', action },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts))

      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()

      fireKey('Escape')
      expect(action).toHaveBeenCalledOnce()
    })
  })

  describe('modal guard', () => {
    it('blocks all shortcuts except Escape when isModalOpen is true', () => {
      const nAction = vi.fn()
      const escAction = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action: nAction },
        { key: 'Escape', category: 'Navigation', description: 'Close', action: escAction },
      ]
      renderHook(() => useKeyboardShortcuts(shortcuts, { isModalOpen: true }))

      fireKey('n')
      expect(nAction).not.toHaveBeenCalled()

      fireKey('Escape')
      expect(escAction).toHaveBeenCalledOnce()
    })
  })

  describe('cleanup', () => {
    it('removes event listener on unmount', () => {
      const action = vi.fn()
      const shortcuts: ShortcutDef[] = [
        { key: 'n', category: 'Actions', description: 'New chat', action },
      ]
      const { unmount } = renderHook(() => useKeyboardShortcuts(shortcuts))
      unmount()
      fireKey('n')
      expect(action).not.toHaveBeenCalled()
    })
  })
})


function keydown(init: KeyboardEventInit & { key: string }): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, ...init })
}

const def = (key: string, modifiers: ShortcutDef['modifiers']): ShortcutDef => ({ key, modifiers, category: 'Actions', description: 'x', action: vi.fn() })

describe('the primary modifier is Command on a Mac and Control elsewhere', () => {
  it('reads ⌘T as Command on macOS and refuses Ctrl+T there', () => {
    const newTab = def('t', ['meta'])
    expect(matchesShortcut(keydown({ key: 't', metaKey: true }), newTab, 'mac')).toBe(true)
    expect(matchesShortcut(keydown({ key: 't', ctrlKey: true }), newTab, 'mac')).toBe(false)
  })

  it.each(['windows', 'linux'] as const)('reads Ctrl+T as the primary modifier on %s and refuses the logo key', (platform) => {
    const newTab = def('t', ['meta'])
    expect(matchesShortcut(keydown({ key: 't', ctrlKey: true }), newTab, platform)).toBe(true)
    expect(matchesShortcut(keydown({ key: 't', metaKey: true }), newTab, platform)).toBe(false)
  })

  it('keeps Ctrl+Tab on the literal Control key on every platform, never Command', () => {
    const next = def('Tab', ['ctrl'])
    for (const platform of ['mac', 'windows', 'linux'] as const) {
      expect(matchesShortcut(keydown({ key: 'Tab', ctrlKey: true }), next, platform)).toBe(true)
      expect(matchesShortcut(keydown({ key: 'Tab', metaKey: true }), next, platform)).toBe(false)
      expect(matchesShortcut(keydown({ key: 'Tab', ctrlKey: true, shiftKey: true }), next, platform)).toBe(false)
    }
    const previous = def('Tab', ['ctrl', 'shift'])
    expect(matchesShortcut(keydown({ key: 'Tab', ctrlKey: true, shiftKey: true }), previous, 'mac')).toBe(true)
  })

  it('tells Mod+T from Mod+Shift+T', () => {
    const reopen = def('t', ['meta', 'shift'])
    expect(matchesShortcut(keydown({ key: 'T', ctrlKey: true, shiftKey: true }), reopen, 'linux')).toBe(true)
    expect(matchesShortcut(keydown({ key: 't', ctrlKey: true }), reopen, 'linux')).toBe(false)
    expect(matchesShortcut(keydown({ key: 'T', ctrlKey: true, shiftKey: true }), def('t', ['meta']), 'linux')).toBe(false)
  })

  it('never takes AltGr (Ctrl+Alt on Windows) for a shortcut, so a German layout can still type { and [', () => {
    const altGraph = keydown({ key: '7', ctrlKey: true, altKey: true })
    vi.spyOn(altGraph, 'getModifierState').mockImplementation((name) => name === 'AltGraph')
    expect(matchesShortcut(altGraph, def('7', ['meta', 'alt']), 'windows')).toBe(false)
    // A deliberate Ctrl+Alt (no AltGr key on the keyboard) still matches.
    expect(matchesShortcut(keydown({ key: '7', ctrlKey: true, altKey: true }), def('7', ['meta', 'alt']), 'windows')).toBe(true)
  })

  it('fires Ctrl shortcuts on Windows through the hook, with the platform pinned', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('w', ['meta']), action }], { platform: 'windows' }))
    fireKey('w', { ctrlKey: true })
    expect(action).toHaveBeenCalledOnce()
    fireKey('w', { metaKey: true })
    expect(action).toHaveBeenCalledOnce()
  })

  it('detects the platform from the host when none is pinned', () => {
    const action = vi.fn()
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32')
    renderHook(() => useKeyboardShortcuts([{ ...def('w', ['meta']), action }]))
    fireKey('w', { ctrlKey: true })
    expect(action).toHaveBeenCalledOnce()
  })
})

describe('shortcuts work while the focus is in a composer', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it.each(['textarea', 'input'] as const)('runs a modifier shortcut from a focused %s', (tag) => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), action }], { platform: 'linux' }))
    const field = document.body.appendChild(document.createElement(tag))
    field.focus()
    field.dispatchEvent(keydown({ key: 't', ctrlKey: true }))
    expect(action).toHaveBeenCalledOnce()
  })

  it('runs Ctrl+Tab from a contenteditable composer and cancels the key', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('Tab', ['ctrl']), action }], { platform: 'mac' }))
    const editor = document.body.appendChild(document.createElement('div'))
    editor.setAttribute('contenteditable', 'true')
    Object.defineProperty(editor, 'isContentEditable', { value: true })
    editor.tabIndex = 0
    editor.focus()
    const event = keydown({ key: 'Tab', ctrlKey: true, cancelable: true })
    editor.dispatchEvent(event)
    expect(action).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
  })
})

describe('the desktop shell menu delivers the same shortcut', () => {
  const menu = (detail: unknown) => window.dispatchEvent(new CustomEvent(MENU_SHORTCUT_EVENT, { detail }))

  it('runs the shortcut a menu activation names', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), id: 'new-tab', action }], { platform: 'mac' }))
    menu('new-tab')
    expect(action).toHaveBeenCalledOnce()
  })

  it('ignores an id it does not know, a non-string, and a disabled shortcut', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), id: 'new-tab', action, enabled: false }], { platform: 'mac' }))
    menu('new-tab')
    menu('summon-a-pony')
    menu({ id: 'new-tab' })
    expect(action).not.toHaveBeenCalled()
  })

  it('does not act twice when the key and the menu both deliver one press', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), id: 'new-tab', action }], { platform: 'windows' }))
    fireKey('t', { ctrlKey: true })
    menu('new-tab')
    expect(action).toHaveBeenCalledOnce()
  })

  it('does not act twice for the menu first and the key second', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), id: 'new-tab', action }], { platform: 'windows' }))
    menu('new-tab')
    fireKey('t', { ctrlKey: true })
    expect(action).toHaveBeenCalledOnce()
  })

  it('never suppresses one source repeating itself (a held key walks tabs)', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('Tab', ['ctrl']), id: 'next-tab-ctrl', action }], { platform: 'linux' }))
    fireKey('Tab', { ctrlKey: true })
    fireKey('Tab', { ctrlKey: true })
    fireKey('Tab', { ctrlKey: true })
    expect(action).toHaveBeenCalledTimes(3)
  })

  it('stops listening when the page unmounts', () => {
    const action = vi.fn()
    const { unmount } = renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), id: 'new-tab', action }], { platform: 'mac' }))
    unmount()
    menu('new-tab')
    expect(action).not.toHaveBeenCalled()
  })
})

describe('the embedded terminal keeps its own Ctrl keys', () => {
  afterEach(() => { document.body.innerHTML = '' })

  /** A focused element inside an xterm, as the terminal's hidden textarea is. */
  function focusTerminal(): HTMLElement {
    const host = document.body.appendChild(document.createElement('div'))
    host.className = 'xterm'
    const input = host.appendChild(document.createElement('textarea'))
    input.focus()
    return input
  }

  const toggleSidebar = (action: () => void): ShortcutDef => ({ ...def('\\', ['meta']), id: 'toggle-chat-list-alias', action })

  it.each(['windows', 'linux'] as const)('does not run a Ctrl-mapped shortcut from the terminal on %s (Ctrl+\\ is SIGQUIT there)', (platform) => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([toggleSidebar(action)], { platform }))
    const terminal = focusTerminal()
    const event = keydown({ key: '\\', ctrlKey: true, cancelable: true })
    terminal.dispatchEvent(event)
    expect(action).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('still runs it from an ordinary field on Windows and Linux, and from the terminal on a Mac (Command is not a terminal key)', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([toggleSidebar(action)], { platform: 'linux' }))
    const field = document.body.appendChild(document.createElement('textarea'))
    field.focus()
    field.dispatchEvent(keydown({ key: '\\', ctrlKey: true }))
    expect(action).toHaveBeenCalledOnce()

    const macAction = vi.fn()
    renderHook(() => useKeyboardShortcuts([toggleSidebar(macAction)], { platform: 'mac' }))
    focusTerminal().dispatchEvent(keydown({ key: '\\', metaKey: true }))
    expect(macAction).toHaveBeenCalledOnce()
  })

  it('lets the desktop app\'s tab keys win in the terminal, as in a browser tab strip', () => {
    const action = vi.fn()
    renderHook(() => useKeyboardShortcuts([{ ...def('t', ['meta']), id: 'new-tab', scope: 'desktop', action }], { platform: 'linux' }))
    focusTerminal().dispatchEvent(keydown({ key: 't', ctrlKey: true }))
    expect(action).toHaveBeenCalledOnce()
  })

  it('lets the literal Ctrl+Tab through the terminal too, and a menu activation always runs', () => {
    const tab = vi.fn()
    const menuShortcut = vi.fn()
    renderHook(() => useKeyboardShortcuts([
      { ...def('Tab', ['ctrl']), id: 'next-tab-ctrl', scope: 'desktop', action: tab },
      { ...def('w', ['meta']), id: 'close-tab', action: menuShortcut },
    ], { platform: 'windows' }))
    const terminal = focusTerminal()
    terminal.dispatchEvent(keydown({ key: 'Tab', ctrlKey: true }))
    expect(tab).toHaveBeenCalledOnce()
    terminal.dispatchEvent(keydown({ key: 'w', ctrlKey: true }))
    expect(menuShortcut).not.toHaveBeenCalled()
    window.dispatchEvent(new CustomEvent(MENU_SHORTCUT_EVENT, { detail: 'close-tab' }))
    expect(menuShortcut).toHaveBeenCalledOnce()
  })
})
