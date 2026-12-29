import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_CATALOG, catalogFor, formatKeybinding, keybindingsFor } from '@/lib/commands'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { ShortcutsSection } from '../shortcuts-section'

afterEach(() => {
  delete window.__HUNDREDFOLD_NATIVE__
  vi.restoreAllMocks()
})

const withKeys = (host: 'desktop' | 'web') => catalogFor(host).filter(meta => keybindingsFor(meta, host).length > 0)

describe('Settings shortcuts section', () => {
  it('lists the shortcuts a browser has, without the desktop-only keys', () => {
    render(<ShortcutsSection />)
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(withKeys('web').length)
    expect(rows.some(r => r.textContent?.includes('Reopen Closed Tab'))).toBe(false)
    expect(rows.some(r => r.textContent?.includes('Close All Tabs'))).toBe(false)
  })

  it('lists every keyed command with its keys, the desktop ones too, in the desktop app', () => {
    window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'windows' } as HundredfoldNativeBridge
    render(<ShortcutsSection />)

    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(withKeys('desktop').length)
    expect(rows.some(r => r.textContent?.includes('Ctrl+N'))).toBe(true)
    expect(rows.some(r => r.textContent?.includes('Ctrl+Shift+T'))).toBe(true)

    for (const meta of withKeys('desktop')) {
      const row = rows.find(r => r.textContent?.startsWith(meta.title) && keybindingsFor(meta, 'desktop').every(kb => r.textContent!.includes(formatKeybinding(kb, 'windows'))))
      expect(row, `no row for ${meta.id}`).toBeTruthy()
    }
  })

  it('shows a chord as its keys in turn, and a command with a key per host the one this host has', () => {
    window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'linux' } as HundredfoldNativeBridge
    const { unmount } = render(<ShortcutsSection />)
    const desktopRows = screen.getAllByRole('listitem').map(r => r.textContent ?? '')
    expect(desktopRows.find(r => r.startsWith('Close All Tabs'))).toContain('Ctrl+K Ctrl+W')
    expect(desktopRows.find(r => r.startsWith('Quick Open'))).toContain('Ctrl+P')
    expect(desktopRows.find(r => r.startsWith('Show All Commands'))).toMatch(/Ctrl\+Shift\+P.*F1/)
    unmount()

    delete window.__HUNDREDFOLD_NATIVE__
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    render(<ShortcutsSection />)
    const webRows = screen.getAllByRole('listitem').map(r => r.textContent ?? '')
    expect(webRows.find(r => r.startsWith('Quick Open'))).toContain('Ctrl+K')
    expect(webRows.find(r => r.startsWith('Quick Open'))).not.toContain('Ctrl+P')
  })

  it('groups the shortcuts under their category headings', () => {
    window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'linux' } as HundredfoldNativeBridge
    render(<ShortcutsSection />)

    for (const category of new Set(withKeys('desktop').map(meta => meta.category))) {
      expect(screen.getByRole('list', { name: category })).toBeTruthy()
    }
    expect(COMMAND_CATALOG.length).toBeGreaterThan(0)
  })
})
