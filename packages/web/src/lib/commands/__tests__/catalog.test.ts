import { describe, expect, it } from 'vitest'
import { COMMAND_CATALOG, catalogFor, commandMeta, keybindingsFor } from '../catalog'
import { formatKeybinding, formatKeyStroke } from '../format'
import type { CommandMeta, Keybinding } from '../types'

const byId = (id: string): CommandMeta => {
  const meta = COMMAND_CATALOG.find(candidate => candidate.id === id)
  if (!meta) throw new Error(`no command ${id}`)
  return meta
}

/** A binding as text, whatever its modifier order: what two bindings must differ in to be two bindings. */
function sequenceKey(binding: Keybinding): string {
  return binding.sequence.map(stroke => `${[...(stroke.modifiers ?? [])].sort().join('+')}+${stroke.key.toLowerCase()}`).join(' ')
}

describe('formatKeyStroke and formatKeybinding', () => {
  it('uppercases a single-letter key and leaves a named key as written', () => {
    expect(formatKeyStroke({ key: 'j' }, 'linux')).toBe('J')
    expect(formatKeyStroke({ key: 'Backspace' }, 'linux')).toBe('Backspace')
  })

  it('prefixes modifier symbols in the order given on a Mac', () => {
    expect(formatKeyStroke({ key: 's', modifiers: ['meta', 'alt'] }, 'mac')).toBe('⌘⌥S')
    expect(formatKeyStroke({ key: '[', modifiers: ['meta', 'shift'] }, 'mac')).toBe('⌘⇧[')
    expect(formatKeyStroke({ key: 'Tab', modifiers: ['ctrl'] }, 'mac')).toBe('⌃Tab')
  })

  it('spells the modifiers out on Windows and Linux, where the primary one is Ctrl', () => {
    for (const platform of ['windows', 'linux'] as const) {
      expect(formatKeyStroke({ key: 't', modifiers: ['meta'] }, platform)).toBe('Ctrl+T')
      expect(formatKeyStroke({ key: 't', modifiers: ['meta', 'shift'] }, platform)).toBe('Ctrl+Shift+T')
      expect(formatKeyStroke({ key: 's', modifiers: ['meta', 'alt'] }, platform)).toBe('Ctrl+Alt+S')
      expect(formatKeyStroke({ key: 'Tab', modifiers: ['ctrl', 'shift'] }, platform)).toBe('Ctrl+Shift+Tab')
      expect(formatKeyStroke({ key: '9', modifiers: ['meta'] }, platform)).toBe('Ctrl+9')
    }
  })

  it('writes a chord as its strokes in turn', () => {
    const chord: Keybinding = { sequence: [{ key: 'k', modifiers: ['meta'] }, { key: 'w', modifiers: ['meta'] }] }
    expect(formatKeybinding(chord, 'linux')).toBe('Ctrl+K Ctrl+W')
    expect(formatKeybinding(chord, 'mac')).toBe('⌘K ⌘W')
  })

  it('draws the arrow keys as arrows', () => {
    expect(formatKeybinding(byId('focus-pane-left').keybindings![0], 'mac')).toBe('⌘K ⌘←')
    expect(formatKeybinding(byId('focus-pane-right').keybindings![0], 'linux')).toBe('Ctrl+K Ctrl+→')
  })
})

describe('COMMAND_CATALOG', () => {
  it('has a unique id and a title per command', () => {
    const ids = COMMAND_CATALOG.map(meta => meta.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(COMMAND_CATALOG.every(meta => meta.title.trim().length > 0)).toBe(true)
  })

  it('has no two commands on one key sequence on a host', () => {
    for (const host of ['desktop', 'web'] as const) {
      const sequences = catalogFor(host).flatMap(meta => keybindingsFor(meta, host).map(sequenceKey))
      expect(sequences.filter((sequence, i) => sequences.indexOf(sequence) !== i), host).toEqual([])
    }
  })

  it('keeps every id the shell menu names and every shortcut the chat page had', () => {
    const had = [
      'new-chat', 'next-session', 'prev-session', 'next-employee', 'delete-session', 'delete-session-forward', 'copy-chat',
      'close-overlay', 'focus-chat', 'keyboard-shortcuts', 'close-tab', 'prev-tab', 'next-tab', 'new-tab', 'reopen-tab',
      'next-tab-ctrl', 'prev-tab-ctrl', 'go-last-tab',
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `tab-${n}`),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => `go-tab-${n}`),
    ]
    for (const id of had) expect(commandMeta(id as never), id).toBeDefined()
  })

  it('replaces the chat-list toggle and its alias with the sidebar toggle', () => {
    expect(commandMeta('toggle-chat-list' as never)).toBeUndefined()
    expect(commandMeta('toggle-chat-list-alias' as never)).toBeUndefined()
    expect(byId('toggle-sidebar').keybindings?.map(sequenceKey)).toEqual(['meta+b', 'alt+meta+s'])
    // Mod+\ moved to Split Right.
    expect(byId('split-right').keybindings?.map(sequenceKey)).toEqual(['meta+\\'])
  })

  it('marks the keys that are no commands as palette-less', () => {
    expect(COMMAND_CATALOG.filter(meta => meta.palette === false).map(meta => meta.id)).toEqual(expect.arrayContaining([
      'close-overlay', 'delete-session-forward', 'next-tab-ctrl', 'prev-tab-ctrl', 'go-last-tab', 'tab-1', 'go-tab-1',
    ]))
    expect(byId('new-chat').palette).not.toBe(false)
    expect(byId('delete-session').palette).not.toBe(false)
  })

  it('binds the palette per host: Mod+Shift+P and F1 on desktop, F1 and Mod+K on the web', () => {
    const show = (host: 'desktop' | 'web') => keybindingsFor(byId('show-commands'), host).map(formatKeybindingForTest)
    const open = (host: 'desktop' | 'web') => keybindingsFor(byId('quick-open'), host).map(formatKeybindingForTest)
    expect(show('desktop')).toEqual(['Ctrl+Shift+P', 'F1'])
    expect(show('web')).toEqual(['F1'])
    expect(open('desktop')).toEqual(['Ctrl+P'])
    expect(open('web')).toEqual(['Ctrl+K'])
  })

  it('never binds Mod+P or Mod+Shift+P in a browser (print, private window)', () => {
    const webSequences = catalogFor('web').flatMap(meta => keybindingsFor(meta, 'web').map(sequenceKey))
    expect(webSequences).not.toContain('meta+p')
    expect(webSequences).not.toContain('meta+shift+p')
  })

  it('makes Mod+K only a chord prefix on the desktop, and also Quick Open on the web', () => {
    const lone = (host: 'desktop' | 'web') => catalogFor(host).flatMap(meta => keybindingsFor(meta, host)).filter(kb => kb.sequence.length === 1 && sequenceKey(kb) === 'meta+k')
    expect(lone('desktop')).toEqual([])
    expect(lone('web')).toHaveLength(1)
    const chords = catalogFor('desktop').flatMap(meta => keybindingsFor(meta, 'desktop').filter(kb => kb.sequence.length === 2).map(kb => `${meta.id} ${formatKeybindingForTest(kb)}`))
    expect(chords).toEqual([
      'keyboard-shortcuts Ctrl+K Ctrl+S',
      'focus-pane-left Ctrl+K Ctrl+←',
      'focus-pane-right Ctrl+K Ctrl+→',
      'close-all-tabs Ctrl+K Ctrl+W',
    ])
  })

  it('keys Close All Tabs on the desktop only, where the browser does not keep Mod+W, and gives Close Other Tabs no key', () => {
    // The command is the web's too (the palette lists it); only its chord is the desktop's.
    expect(catalogFor('web').map(meta => meta.id)).toContain('close-all-tabs')
    expect(keybindingsFor(byId('close-all-tabs'), 'web')).toEqual([])
    expect(byId('close-other-tabs').keybindings).toBeUndefined()
  })

  it('keys Close Tab on the desktop only: a browser keeps Mod+W, so the web lists no key that cannot work', () => {
    expect(catalogFor('web').map(meta => meta.id)).toContain('close-tab')
    expect(keybindingsFor(byId('close-tab'), 'web')).toEqual([])
    expect(keybindingsFor(byId('close-tab'), 'desktop').map(formatKeybindingForTest)).toEqual(['Ctrl+W'])
  })

  it('gives the todo and cron verbs a title and no key, for part of the app that owns them to register', () => {
    for (const id of ['todo-assign', 'todo-move', 'todo-new', 'cron-run']) {
      expect(byId(id).keybindings, id).toBeUndefined()
    }
    expect(byId('todo-assign')).toMatchObject({ title: 'Assign…', category: 'Todo' })
    expect(byId('cron-run')).toMatchObject({ title: 'Run Now…', category: 'Cron' })
  })

  it('names every key the desktop app adds, each bound on the desktop only and winning in the terminal', () => {
    const desktop = COMMAND_CATALOG.filter(meta => meta.keybindings?.some(kb => kb.host === 'desktop' && kb.winsInTerminal))
    expect(desktop.map(meta => meta.id)).toEqual(expect.arrayContaining([
      'new-tab', 'reopen-tab', 'next-tab-ctrl', 'prev-tab-ctrl',
      'go-tab-1', 'go-tab-2', 'go-tab-3', 'go-tab-4', 'go-tab-5', 'go-tab-6', 'go-tab-7', 'go-tab-8', 'go-last-tab',
    ]))
    expect(byId('new-tab').keybindings?.map(sequenceKey)).toEqual(['meta+n'])
    expect(byId('reopen-tab').keybindings?.map(sequenceKey)).toEqual(['meta+shift+t'])
    expect(byId('next-tab-ctrl').keybindings?.map(sequenceKey)).toEqual(['ctrl+tab'])
    expect(byId('prev-tab-ctrl').keybindings?.map(sequenceKey)).toEqual(['ctrl+shift+tab'])
    expect(byId('go-last-tab').keybindings?.map(sequenceKey)).toEqual(['meta+9'])
  })

  it('binds New Chat in New Tab to Mod+N and leaves Mod+T unbound', () => {
    for (const host of ['desktop', 'web'] as const) {
      const sequences = catalogFor(host).flatMap(meta => keybindingsFor(meta, host).map(sequenceKey))
      expect(sequences, host).not.toContain('meta+t')
    }
    expect(keybindingsFor(byId('new-tab'), 'desktop').map(sequenceKey)).toEqual(['meta+n'])
  })

  it('offers the desktop-only commands in the desktop app only', () => {
    expect(catalogFor('web').some(meta => meta.host === 'desktop')).toBe(false)
    expect(catalogFor('desktop').some(meta => meta.host === 'web')).toBe(false)
    expect(catalogFor('web').map(meta => meta.id)).not.toContain('reload-window')
    expect(catalogFor('web').map(meta => meta.id)).not.toContain('switch-gateway')
    expect(catalogFor('desktop').map(meta => meta.id)).toContain('switch-gateway')
  })

  it('has only Switch Gateway and Reload Window as commands the web does not have', () => {
    expect(COMMAND_CATALOG.filter(meta => meta.host === 'desktop').map(meta => meta.id)).toEqual(['switch-gateway', 'reload-window'])
  })

  it('keeps the tab commands in the web palette, with the key they have on the desktop only', () => {
    for (const id of ['new-tab', 'reopen-tab'] as const) {
      expect(catalogFor('web').map(meta => meta.id), id).toContain(id)
      expect(byId(id).palette, id).not.toBe(false)
      expect(keybindingsFor(byId(id), 'web'), id).toEqual([])
      expect(keybindingsFor(byId(id), 'desktop'), id).not.toEqual([])
    }
  })

  it('leaves the keys that yield to the terminal off the winsInTerminal list', () => {
    // Ctrl+K is kill-line there; Ctrl+B and Ctrl+\ are the shell's too.
    const winning = COMMAND_CATALOG.filter(meta => meta.keybindings?.some(kb => kb.winsInTerminal)).map(meta => meta.id)
    for (const id of ['keyboard-shortcuts', 'close-all-tabs', 'toggle-sidebar', 'split-right', 'close-tab', 'reload-window']) expect(winning).not.toContain(id)
    expect(winning).toEqual(expect.arrayContaining(['show-commands', 'quick-open']))
  })
})

function formatKeybindingForTest(binding: Keybinding): string {
  return formatKeybinding(binding, 'linux')
}

describe('the Statistics commands', () => {
  it('are in the palette, with no key of their own, on both hosts', () => {
    for (const id of ['open-statistics', 'statistics-7d', 'statistics-30d', 'statistics-90d']) {
      const meta = byId(id)
      expect([meta.category, meta.palette, meta.host, meta.keybindings]).toEqual(['Navigation', undefined, undefined, undefined])
    }
  })
})
