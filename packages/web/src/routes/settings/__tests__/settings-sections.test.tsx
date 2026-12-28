import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'
import { SETTINGS_SECTIONS } from '@/components/shell/tabs/app-tabs'
import { renderSettingsAt } from './settings-sections-support'

const apiMocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  getOrg: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ api: apiMocks }))
vi.mock('@/apps/api', () => ({ appsApi: { list: async () => [] } }))
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'dark', setTheme: vi.fn() }) }))
vi.mock('@/routes/settings-provider', () => ({
  useSettings: () => ({
    settings: {},
    setAccentColor: vi.fn(),
    setCompanyName: vi.fn(),
    setPortalName: vi.fn(),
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

const sectionList = () => screen.getByRole('navigation', { name: 'Settings sections' })
const current = () => within(sectionList()).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.textContent)
const shownSection = () => document.querySelector<HTMLElement>('[data-settings-section]')!.dataset.settingsSection

describe('Settings, a section at a time', () => {
  beforeEach(() => {
    apiMocks.getConfig.mockResolvedValue({ config: {}, revision: 'rev-1' })
    apiMocks.updateConfig.mockResolvedValue({ revision: 'rev-2' })
    apiMocks.getOrg.mockResolvedValue({ employees: [] })
  })

  it('lists every section in order, each at its own address, and shows Appearance when none is named', () => {
    renderSettingsAt(SettingsPage, '')

    expect(within(sectionList()).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(SETTINGS_SECTIONS.filter((id) => id !== 'calendar').map((id) => `/settings/${id}`))
    expect(current()).toEqual(['Appearance'])
    expect(shownSection()).toBe('appearance')
  })

  it('shows only the section the address names', async () => {
    renderSettingsAt(SettingsPage, 'logging')

    expect(await screen.findByRole('combobox', { name: 'Log level' })).toBeTruthy()
    expect(current()).toEqual(['Logging'])
    expect(screen.queryByText('Appearance', { selector: 'section *' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Interrupt on new message' })).toBeNull()
  })

  it('has no Plugins section', () => {
    renderSettingsAt(SettingsPage, '')

    expect(within(sectionList()).queryByRole('link', { name: 'Plugins' })).toBeNull()
  })

  it('offers no transparency choice in Appearance', () => {
    renderSettingsAt(SettingsPage, 'appearance')

    expect(screen.queryByText('Transparency')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reduced' })).toBeNull()
  })

  it('keeps the save status above the section it is saving', async () => {
    renderSettingsAt(SettingsPage, 'sessions')
    fireEvent.click(await screen.findByRole('switch', { name: 'Interrupt on new message' }))

    const status = await screen.findByRole('status')
    await waitFor(() => expect(status.textContent).toMatch(/Sav/))
    const sectionTitle = screen.getByText('Sessions', { selector: 'section *' })
    expect(status.compareDocumentPosition(sectionTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('names the way back to the list for a narrow pane, where a section is pushed over it', () => {
    renderSettingsAt(SettingsPage, 'voice')

    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings')
  })
})

// Both columns are in the document here: which one a narrow pane hides is the stylesheet's.
describe('the level-1 heading of Settings', () => {
  const levelOne = () => screen.getAllByRole('heading', { level: 1 }).map((heading) => heading.textContent)

  beforeEach(() => {
    apiMocks.getConfig.mockResolvedValue({ config: {}, revision: 'rev-1' })
    apiMocks.getOrg.mockResolvedValue({ employees: [] })
  })

  it('is the Apps page’s own when that section is shown, with the list’s name a level below', () => {
    const client = new QueryClient()
    renderSettingsAt(() => <QueryClientProvider client={client}><SettingsPage /></QueryClientProvider>, 'apps')

    expect(levelOne()).toEqual(['Apps'])
    expect(screen.getByRole('heading', { level: 2, name: 'Settings' })).toBeTruthy()
  })

  it('is the list’s name beside any other section, and the section’s own where the list is not shown', () => {
    renderSettingsAt(SettingsPage, 'logging')

    expect(levelOne()).toEqual(['Settings', 'Logging'])
    // One of the two at any width: the list's where there is room for it, the section's below that.
    const [list, section] = screen.getAllByRole('heading', { level: 1 })
    expect(list!.closest('nav')!.classList).toContain('hidden')
    expect(list!.closest('nav')!.classList).toContain('@min-[640px]/settings:block')
    expect(section!.className).toBe('sr-only @min-[640px]/settings:hidden')
  })
})

