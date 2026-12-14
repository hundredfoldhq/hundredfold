import { describe, it, expect, vi } from 'vitest'
import {
  SHORTCUT_CATALOG,
  buildShortcuts,
  catalogFor,
  formatShortcutKeys,
  type ShortcutBinding,
  type ShortcutId,
} from '../shortcut-catalog'

/** A binding for every catalogued shortcut, so a test can drift one side only. */
function allBindings(): Record<ShortcutId, ShortcutBinding> {
  const bindings = {} as Record<ShortcutId, ShortcutBinding>
  for (const meta of SHORTCUT_CATALOG) bindings[meta.id] = { action: vi.fn() }
  return bindings
}

describe('formatShortcutKeys', () => {
  it('uppercases a single-letter key', () => {
    expect(formatShortcutKeys({ key: 'j' })).toBe('J')
  })

  it('leaves a named key as written', () => {
    expect(formatShortcutKeys({ key: 'Backspace' })).toBe('Backspace')
  })

  it('prefixes modifier symbols in the order given on a Mac', () => {
    expect(formatShortcutKeys({ key: 's', modifiers: ['meta', 'alt'] }, 'mac')).toBe('⌘⌥S')
    expect(formatShortcutKeys({ key: '[', modifiers: ['meta', 'shift'] }, 'mac')).toBe('⌘⇧[')
    expect(formatShortcutKeys({ key: 'Tab', modifiers: ['ctrl'] }, 'mac')).toBe('⌃Tab')
  })

  it('spells the modifiers out on Windows and Linux, where the primary one is Ctrl', () => {
    for (const platform of ['windows', 'linux'] as const) {
      expect(formatShortcutKeys({ key: 't', modifiers: ['meta'] }, platform)).toBe('Ctrl+T')
      expect(formatShortcutKeys({ key: 't', modifiers: ['meta', 'shift'] }, platform)).toBe('Ctrl+Shift+T')
      expect(formatShortcutKeys({ key: 's', modifiers: ['meta', 'alt'] }, platform)).toBe('Ctrl+Alt+S')
      expect(formatShortcutKeys({ key: 'Tab', modifiers: ['ctrl', 'shift'] }, platform)).toBe('Ctrl+Shift+Tab')
      expect(formatShortcutKeys({ key: '9', modifiers: ['meta'] }, platform)).toBe('Ctrl+9')
    }
  })
})

describe('SHORTCUT_CATALOG', () => {
  it('has a unique id per entry', () => {
    const ids = SHORTCUT_CATALOG.map(s => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('has no two entries on one key combination', () => {
    const combos = SHORTCUT_CATALOG.map(s => `${[...(s.modifiers ?? [])].sort().join('+')}+${s.key.toLowerCase()}`)
    expect(new Set(combos).size).toBe(combos.length)
  })

  it('names every key the desktop app adds, each as a desktop-only entry', () => {
    const desktop = SHORTCUT_CATALOG.filter(s => s.scope === 'desktop')
    expect(desktop.map(s => s.id)).toEqual([
      'new-tab', 'reopen-tab', 'next-tab-ctrl', 'prev-tab-ctrl',
      'go-tab-1', 'go-tab-2', 'go-tab-3', 'go-tab-4', 'go-tab-5', 'go-tab-6', 'go-tab-7', 'go-tab-8', 'go-last-tab',
    ])
    const byId = Object.fromEntries(desktop.map(s => [s.id, s]))
    expect(byId['new-tab']).toMatchObject({ key: 't', modifiers: ['meta'] })
    expect(byId['reopen-tab']).toMatchObject({ key: 't', modifiers: ['meta', 'shift'] })
    expect(byId['next-tab-ctrl']).toMatchObject({ key: 'Tab', modifiers: ['ctrl'] })
    expect(byId['prev-tab-ctrl']).toMatchObject({ key: 'Tab', modifiers: ['ctrl', 'shift'] })
    expect(byId['go-tab-8']).toMatchObject({ key: '8', modifiers: ['meta'] })
    expect(byId['go-last-tab']).toMatchObject({ key: '9', modifiers: ['meta'] })
  })

  it('offers the desktop keys in the desktop app only', () => {
    expect(catalogFor(true)).toHaveLength(SHORTCUT_CATALOG.length)
    expect(catalogFor(false).some(s => s.scope === 'desktop')).toBe(false)
    expect(catalogFor(false).length).toBe(SHORTCUT_CATALOG.length - 13)
  })
})

describe('buildShortcuts', () => {
  it('leaves the desktop keys out in a browser, where the browser keeps them', () => {
    const built = buildShortcuts(allBindings(), { native: false })
    expect(built.map(s => s.id)).not.toContain('new-tab')
    expect(built.map(s => s.id)).not.toContain('go-last-tab')
    expect(built.map(s => s.id)).toContain('close-tab')
  })

  it('returns one shortcut per catalog entry, carrying its binding', () => {
    const bindings = allBindings()
    const built = buildShortcuts(bindings, { native: true })

    expect(built).toHaveLength(SHORTCUT_CATALOG.length)
    built.forEach((shortcut, i) => {
      const meta = SHORTCUT_CATALOG[i]
      expect(shortcut.id).toBe(meta.id)
      expect(shortcut.scope).toBe(meta.scope)
      expect(shortcut.key).toBe(meta.key)
      expect(shortcut.modifiers).toEqual(meta.modifiers)
      expect(shortcut.category).toBe(meta.category)
      expect(shortcut.description).toBe(meta.description)
      expect(shortcut.action).toBe(bindings[meta.id].action)
    })
  })

  it('carries the binding’s enabled flag through', () => {
    const bindings = allBindings()
    bindings['copy-chat'] = { action: vi.fn(), enabled: false }
    const built = buildShortcuts(bindings, { native: true })
    const copyChat = built[SHORTCUT_CATALOG.findIndex(s => s.id === 'copy-chat')]
    expect(copyChat.enabled).toBe(false)
  })

  it('fails when the catalog gains an id the bindings do not cover', () => {
    const bindings = allBindings()
    delete (bindings as Record<string, ShortcutBinding>)['next-session']
    expect(() => buildShortcuts(bindings)).toThrow(/next-session/)
  })

  it('fails when the bindings carry an id the catalog does not have', () => {
    const bindings = allBindings() as Record<string, ShortcutBinding>
    bindings['summon-a-pony'] = { action: vi.fn() }
    expect(() => buildShortcuts(bindings as Record<ShortcutId, ShortcutBinding>)).toThrow(/summon-a-pony/)
  })
})
