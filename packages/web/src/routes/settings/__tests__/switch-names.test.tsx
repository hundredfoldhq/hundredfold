import { screen } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'
import { forEachConfigSection } from './settings-sections-support'

const apiMocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  getOrg: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ api: apiMocks }))
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'dark', setTheme: vi.fn() }) }))
vi.mock('@/routes/settings-provider', () => ({
  useSettings: () => ({
    settings: {},
    setAccentColor: vi.fn(),
    setCompanyName: vi.fn(),
    setPortalName: vi.fn(),
    setPortalSubtitle: vi.fn(),
    setOperatorName: vi.fn(),
    setPortalEmoji: vi.fn(),
    setLanguage: vi.fn(),
    resetAll: vi.fn(),
  }),
}))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))
vi.mock('@/hooks/use-onboarding', () => ({ useOnboarding: () => ({ data: undefined }) }))
vi.mock('@/components/ui/emoji-picker', () => ({ EmojiPicker: () => null }))
vi.mock('@/components/auth/remote-access-panel', () => ({ RemoteAccessPanel: () => null }))
vi.mock('@/routes/auth-provider', () => ({
  useAuth: () => ({
    authState: {},
    devices: [],
    createPairingCode: vi.fn(),
    logout: vi.fn(),
    unpairDevice: vi.fn(),
  }),
}))

describe('Settings control names', () => {
  beforeEach(() => {
    apiMocks.getConfig.mockResolvedValue({ config: {}, revision: 'rev-1' })
    apiMocks.updateConfig.mockResolvedValue({})
    apiMocks.getOrg.mockResolvedValue({ employees: [] })
  })

  it('gives every switch an accessible name, the connector and logging ones included', async () => {
    const names: string[] = []
    await forEachConfigSection(SettingsPage, () => {
      const unnamed = screen.queryAllByRole('switch').filter((toggle) => !toggle.getAttribute('aria-label'))
      expect(unnamed).toHaveLength(0)
      names.push(...screen.queryAllByRole('switch').map((toggle) => toggle.getAttribute('aria-label') ?? ''))
    })
    for (const name of [
      'Share Slack session in channel',
      'Ignore old Slack messages on boot',
      'Ignore old Telegram messages on boot',
      'Log to stdout',
      'Log to file',
    ]) {
      expect(names).toContain(name)
    }
  })

  it('names every select from the label of its row when it carries none of its own', async () => {
    let count = 0
    let defaultEngine = false
    await forEachConfigSection(SettingsPage, () => {
      const selects = screen.queryAllByRole('combobox')
      count += selects.length
      for (const select of selects) {
        expect(select.getAttribute('aria-label') || select.getAttribute('aria-labelledby')).toBeTruthy()
      }
      defaultEngine ||= screen.queryByRole('combobox', { name: 'Default Engine' }) !== null
    })
    expect(count).toBeGreaterThan(3)
    expect(defaultEngine).toBe(true)
  })
})
