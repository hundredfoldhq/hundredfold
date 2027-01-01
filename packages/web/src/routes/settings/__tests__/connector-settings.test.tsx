import { fireEvent, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'
import { renderSettingsAt } from './settings-sections-support'

const apiMocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  getOrg: vi.fn(),
  getConnectors: vi.fn(),
  getConnectorQr: vi.fn(),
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

const connectors = {
  slack: {},
  whatsapp: {},
  instances: [
    { id: 'wa-second', type: 'whatsapp' },
    { id: 'tg-second', type: 'telegram' },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  apiMocks.getConfig.mockResolvedValue({ config: { connectors }, revision: 'rev-1' })
  apiMocks.updateConfig.mockResolvedValue({})
  apiMocks.getOrg.mockResolvedValue({ employees: [] })
  apiMocks.getConnectors.mockResolvedValue([
    { name: 'whatsapp', instanceId: 'whatsapp', status: 'running' },
    { name: 'whatsapp', instanceId: 'wa-second', status: 'qr_pending' },
  ])
  apiMocks.getConnectorQr.mockResolvedValue({ qr: 'data:image/png;base64,c2Vjb25k' })
})

describe('Settings connectors', () => {
  it('shows a connected WhatsApp as connected, and the QR code of the instance waiting for one', async () => {
    renderSettingsAt(SettingsPage, 'connectors')

    const qr = await screen.findByRole('img', { name: 'WhatsApp QR Code for wa-second' })
    expect(qr.getAttribute('src')).toBe('data:image/png;base64,c2Vjb25k')
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(apiMocks.getConnectorQr.mock.calls).toEqual([['wa-second']])
  })

  it.each([
    ['stopped', [{ name: 'whatsapp', instanceId: 'whatsapp', status: 'stopped' }], 'Not connected'],
    ['not running at all', [], 'Not started — reload connectors to start it'],
  ])('says so when WhatsApp is %s', async (_state, running, words) => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { whatsapp: {} } }, revision: 'rev-1' })
    apiMocks.getConnectors.mockResolvedValue(running)
    renderSettingsAt(SettingsPage, 'connectors')

    expect(await screen.findByText(words)).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('offers no switch for sharing a Slack session, which nothing reads', async () => {
    renderSettingsAt(SettingsPage, 'connectors')

    await screen.findByRole('switch', { name: 'Ignore old Slack messages on boot' })
    expect(screen.queryByText('Share Session in Channel')).toBeNull()
  })

  it('takes a Telegram instance, with its user IDs saved as numbers', async () => {
    renderSettingsAt(SettingsPage, 'connectors')

    const type = await screen.findByRole('combobox', { name: 'tg-second type' }) as HTMLSelectElement
    expect([...type.options].map((option) => option.textContent)).toContain('Telegram')
    expect(type.value).toBe('telegram')
    // The top-level Telegram row and the instance's own.
    const userIds = screen.getAllByRole('textbox', { name: 'Allow From (User IDs)' })
    expect(userIds).toHaveLength(2)
    fireEvent.change(userIds[1]!, { target: { value: '123456789' } })
    fireEvent.blur(userIds[1]!)
    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalled())
    const saved = apiMocks.updateConfig.mock.calls.at(-1)![0] as { connectors: typeof connectors & { instances: Array<{ allowFrom?: unknown }> } }
    expect(saved.connectors.instances[1]!.allowFrom).toEqual([123456789])
  })

  /** The Telegram instance's own allow list, under the top-level row of the same name. */
  async function instanceUserIds() {
    await screen.findByRole('combobox', { name: 'tg-second type' })
    return screen.getAllByRole('textbox', { name: 'Allow From (User IDs)' })[1] as HTMLInputElement
  }
  const savedAllowLists = () => apiMocks.updateConfig.mock.calls.map(([config]) =>
    (config as { connectors: { instances: Array<{ allowFrom?: unknown }> } }).connectors.instances[1]!.allowFrom)

  it('lets a second Telegram user ID be typed, one key at a time', async () => {
    renderSettingsAt(SettingsPage, 'connectors')
    const field = await instanceUserIds()

    for (const key of '111,222') fireEvent.change(field, { target: { value: field.value + key } })

    expect(field.value).toBe('111,222')
    fireEvent.blur(field)
    expect(field.value).toBe('111, 222')
    await waitFor(() => expect(savedAllowLists().at(-1)).toEqual([111, 222]))
  })

  it.each(['@alice', ',', '111, @alice'])('does not save %s, and says the list is unchanged', async (typed) => {
    renderSettingsAt(SettingsPage, 'connectors')
    const field = await instanceUserIds()
    fireEvent.change(field, { target: { value: '123' } })
    fireEvent.blur(field)
    await waitFor(() => expect(savedAllowLists().at(-1)).toEqual([123]))

    fireEvent.change(field, { target: { value: typed } })
    fireEvent.blur(field)

    expect(field.value).toBe(typed)
    expect(screen.getByRole('alert').textContent).toMatch(/not saved/i)
    expect(savedAllowLists().at(-1)).toEqual([123])
  })

  it("saves your account ID once it is finished, for a connector and for an instance", async () => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { telegram: { operatorId: 1001 }, instances: [{ id: 'tg-second', type: 'telegram' }] } }, revision: 'rev-1' })
    renderSettingsAt(SettingsPage, 'connectors')

    // Slack, Discord, Telegram, WhatsApp, then each instance.
    const fields = await screen.findAllByRole('textbox', { name: /Your account ID/ })
    expect(fields).toHaveLength(5)
    expect((fields[2] as HTMLInputElement).value).toBe('1001')

    fireEvent.change(fields[4]!, { target: { value: '2002' } })
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()
    fireEvent.blur(fields[4]!)
    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalled())
    expect(apiMocks.updateConfig.mock.calls.at(-1)![0].connectors.instances[0].operatorId).toBe('2002')
  })
})
