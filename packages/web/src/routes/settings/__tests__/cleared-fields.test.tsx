import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'
import { CONFIG_COMMIT_DEBOUNCE_MS } from '../use-config-commit'
import { renderSettingsAt } from './settings-sections-support'

/* The token fields, which hold a mask for a saved token. A token may only be replaced by a whole one, and
 * removed only on purpose. Every token here is a made-up one. */

const apiMocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  getOrg: vi.fn(),
  getConnectors: vi.fn(),
  getConnectorQr: vi.fn(),
  reloadConnectors: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ api: apiMocks }))
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'dark', setTheme: vi.fn() }) }))
vi.mock('@/routes/settings-provider', () => ({
  useSettings: () => ({
    settings: {},
    setAccentColor: vi.fn(), setCompanyName: vi.fn(), setPortalName: vi.fn(),
    setPortalSubtitle: vi.fn(), setOperatorName: vi.fn(), setPortalEmoji: vi.fn(),
    setLanguage: vi.fn(), resetAll: vi.fn(),
  }),
}))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))
vi.mock('@/hooks/use-onboarding', () => ({ useOnboarding: () => ({ data: undefined }) }))
vi.mock('@/components/ui/emoji-picker', () => ({ EmojiPicker: () => null }))
vi.mock('@/components/auth/remote-access-panel', () => ({ RemoteAccessPanel: () => null }))
vi.mock('@/routes/auth-provider', () => ({
  useAuth: () => ({ authState: {}, devices: [], createPairingCode: vi.fn(), logout: vi.fn(), unpairDevice: vi.fn() }),
}))

type Doc = Record<string, any>

/** Every token field the page draws, in the order it draws them, with where each is written. */
const FIELDS: Array<[name: string, read: (document: Doc) => unknown]> = [
  ['Slack app token', (d) => d.connectors.slack.appToken],
  ['Slack bot token', (d) => d.connectors.slack.botToken],
  ['Discord bot token', (d) => d.connectors.discord.botToken],
  ['Telegram bot token', (d) => d.connectors.telegram.botToken],
  ['dc bot token', (d) => d.connectors.instances[0].botToken],
  ['sl app token', (d) => d.connectors.instances[1].appToken],
  ['sl bot token', (d) => d.connectors.instances[1].botToken],
  ['tg bot token', (d) => d.connectors.instances[2].botToken],
]

beforeEach(() => {
  vi.clearAllMocks()
  apiMocks.getConfig.mockResolvedValue({
    config: {
      connectors: {
        slack: { appToken: '***', botToken: '***' },
        discord: { botToken: '***' },
        telegram: { botToken: '***' },
        instances: [
          { id: 'dc', type: 'discord', botToken: '***' },
          { id: 'sl', type: 'slack', appToken: '***', botToken: '***' },
          { id: 'tg', type: 'telegram', botToken: '***' },
        ],
      },
      cron: { defaultDelivery: { connector: 'web', channel: '#general' } },
    },
    revision: 'rev-1',
  })
  apiMocks.updateConfig.mockResolvedValue({ revision: 'rev-2' })
  apiMocks.getOrg.mockResolvedValue({ employees: [] })
  apiMocks.getConnectors.mockResolvedValue([])
})

async function open(section = 'connectors') {
  const user = userEvent.setup()
  renderSettingsAt(SettingsPage, section)
  await waitFor(() => expect(screen.queryByText('Loading gateway config...')).toBeNull())
  return user
}

const tokenBox = (index: number) => document.querySelectorAll<HTMLInputElement>('input[type="password"]')[index]!
const pastTheDebounce = () => new Promise((resolve) => setTimeout(resolve, CONFIG_COMMIT_DEBOUNCE_MS + 150))
const written = () => waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalled()).then(() => apiMocks.updateConfig.mock.calls.at(-1)![0] as Doc)

describe.each(FIELDS.map(([name, read], index) => ({ name, read, index })))('the $name field', ({ name, read, index }) => {
  it('is empty for a saved token, and a Backspace in it writes nothing', async () => {
    const user = await open()
    expect(tokenBox(index).value).toBe('')
    expect(tokenBox(index).placeholder).toBe('Saved. Type to replace')
    // A browser must not fill its saved password into an empty box that replaces a token.
    expect(tokenBox(index).autocomplete).toBe('new-password')

    await user.type(tokenBox(index), '{Backspace}')
    await user.tab()
    await pastTheDebounce()

    expect(apiMocks.updateConfig).not.toHaveBeenCalled()
  })

  it('writes a typed token whole, once it is finished', async () => {
    const user = await open()
    await user.type(tokenBox(index), 'fake-new-token')
    await pastTheDebounce()
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()

    await user.keyboard('{Enter}')

    expect(read(await written())).toBe('fake-new-token')
    expect(tokenBox(index).value).toBe('')
  })

  it('removes the token with its own button', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: `Remove saved ${name}` }))

    expect(read(await written())).toBeNull()
    expect(screen.queryByRole('button', { name: `Remove saved ${name}` })).toBeNull()
  })
})

describe('a setting cleared on the page', () => {
  it('sends a null for cron delivery set to None, which is what deletes it', async () => {
    await open('cron')
    fireEvent.change(screen.getByRole('combobox', { name: 'Cron delivery connector' }), { target: { value: '' } })

    expect((await written()).cron).toEqual({ defaultDelivery: null })
  })

  it('sends a null for the model overrides that Reset drops', async () => {
    apiMocks.getConfig.mockResolvedValue({ config: { models: { claude: { hidden: ['old'], models: [] } } }, revision: 'rev-1' })
    await open('engines')
    fireEvent.click(await screen.findByRole('button', { name: /^Reset$/ }))

    expect((await written()).models).toEqual({ claude: null })
  })
})
