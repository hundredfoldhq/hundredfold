import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SHORTCUT_CATALOG, catalogFor, formatShortcutKeys } from '@/lib/shortcut-catalog'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { ShortcutsSection } from '../shortcuts-section'

afterEach(() => {
  delete window.__HUNDREDFOLD_NATIVE__
  vi.restoreAllMocks()
})

describe('Settings shortcuts section', () => {
  it('lists the shortcuts a browser has, without the desktop-only keys', () => {
    render(<ShortcutsSection />)
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(catalogFor(false).length)
    expect(rows.some(r => r.textContent?.includes('Reopen closed tab'))).toBe(false)
  })

  it('lists every catalogued shortcut with its key label, the desktop keys too, in the desktop app', () => {
    window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'windows' } as HundredfoldNativeBridge
    render(<ShortcutsSection />)

    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(SHORTCUT_CATALOG.length)
    expect(rows.some(r => r.textContent?.includes('Ctrl+Shift+T'))).toBe(true)

    for (const meta of SHORTCUT_CATALOG) {
      const label = formatShortcutKeys(meta)
      const row = rows.find(r => r.textContent?.includes(meta.description) && r.textContent.includes(label))
      expect(row, `no row for ${meta.id}`).toBeTruthy()
    }
  })

  it('groups the shortcuts under their category headings', () => {
    window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'linux' } as HundredfoldNativeBridge
    render(<ShortcutsSection />)

    for (const category of new Set(SHORTCUT_CATALOG.map(s => s.category))) {
      expect(screen.getByRole('list', { name: category })).toBeTruthy()
    }
  })
})
