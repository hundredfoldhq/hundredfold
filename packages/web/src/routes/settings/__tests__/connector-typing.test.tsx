import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'
import { CONFIG_COMMIT_DEBOUNCE_MS } from '../use-config-commit'
import { renderSettingsAt } from './settings-sections-support'

/* The connector fields, typed one key at a time as a person does it. A list or an ID is
 * only right once it is finished, so what is checked is both what gets written at the
 * end and that nothing half typed was written on the way there. */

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

interface Saved {
  connectors: {
    slack: { allowFrom?: unknown }
    telegram: { allowFrom?: unknown }
    instances?: Array<{ id: string; allowFrom?: unknown }>
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  apiMocks.getConfig.mockResolvedValue({
    config: {
      connectors: {
        slack: {},
        telegram: {},
        instances: [
          { id: 'wa-second', type: 'whatsapp' },
          { id: 'tg-second', type: 'telegram' },
        ],
      },
    },
    revision: 'rev-1',
  })
  apiMocks.updateConfig.mockResolvedValue({ revision: 'rev-2' })
  apiMocks.getOrg.mockResolvedValue({ employees: [] })
  apiMocks.getConnectors.mockResolvedValue([])
})

async function open() {
  const user = userEvent.setup()
  const view = renderSettingsAt(SettingsPage, 'connectors')
  await screen.findAllByRole('textbox', { name: 'Instance ID' })
  return { user, view }
}

const slackUsers = () => screen.getByRole('textbox', { name: 'Allowed Users' }) as HTMLInputElement
/** The top-level Telegram row first, then the instance's own. */
const telegramIds = () => screen.getAllByRole('textbox', { name: 'Allow From (User IDs)' }) as HTMLInputElement[]
const instanceId = (index: number) => screen.getAllByRole('textbox', { name: 'Instance ID' })[index] as HTMLInputElement

const pastTheDebounce = () => new Promise((resolve) => setTimeout(resolve, CONFIG_COMMIT_DEBOUNCE_MS + 150))

async function lastSaved(): Promise<Saved> {
  await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalled())
  return apiMocks.updateConfig.mock.calls.at(-1)![0] as Saved
}

describe('typing into a connector field', () => {
  it('keeps the commas of a list of names, and writes it once the field is left', async () => {
    const { user } = await open()

    await user.type(slackUsers(), 'U1, U2')
    expect(slackUsers().value).toBe('U1, U2')
    await pastTheDebounce()
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()

    await user.tab()
    expect((await lastSaved()).connectors.slack.allowFrom).toEqual(['U1', 'U2'])
  })

  it('writes Telegram user IDs as numbers, with no zero for a trailing comma', async () => {
    const { user } = await open()

    await user.type(telegramIds()[0]!, '111, 222, ')
    await user.type(telegramIds()[1]!, '333,444')
    await user.tab()

    const saved = await lastSaved()
    expect(saved.connectors.telegram.allowFrom).toEqual([111, 222])
    expect(saved.connectors.instances![1]!.allowFrom).toEqual([333, 444])
  })

  it('writes an emptied list as empty, so the stored one is not kept', async () => {
    const { user } = await open()
    await user.type(slackUsers(), 'U1{Enter}')
    await lastSaved()

    await user.clear(slackUsers())
    await user.tab()

    await waitFor(async () => expect((await lastSaved()).connectors.slack.allowFrom).toEqual([]))
  })

  it('takes a whole Instance ID without losing focus, and never writes part of one', async () => {
    const { user } = await open()
    const field = instanceId(0)

    await user.type(field, '-abc')
    expect(instanceId(0)).toBe(field)
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('wa-second-abc')
    await pastTheDebounce()
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()

    await user.keyboard('{Enter}')
    expect((await lastSaved()).connectors.instances!.map((i) => i.id)).toEqual(['wa-second-abc', 'tg-second'])
    expect(apiMocks.updateConfig).toHaveBeenCalledTimes(1)
  })

  it('writes what was typed when the page is left straight afterwards', async () => {
    const { user, view } = await open()

    await user.type(slackUsers(), 'U1, U2')
    view.unmount()

    expect((await lastSaved()).connectors.slack.allowFrom).toEqual(['U1', 'U2'])
  })

  it('asks the browser before the tab closes on an unwritten entry', async () => {
    const { user } = await open()
    const closing = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(closing()).toBe(false)

    await user.type(slackUsers(), 'U1')
    expect(closing()).toBe(true)

    await user.tab()
    expect(closing()).toBe(false)
  })

  // A tap on a phone does not always blur the field first; fireEvent leaves the focus where it was.
  it('does not bring back an instance removed while one of its fields was being typed in', async () => {
    const { user } = await open()
    await user.type(instanceId(0), '-abc')

    fireEvent.click(screen.getByRole('button', { name: 'Remove wa-second' }))
    await pastTheDebounce()

    expect((await lastSaved()).connectors.instances!.map((i) => i.id)).toEqual(['tg-second'])
    expect(instanceId(0).value).toBe('tg-second')
  })

  it('keeps what is half typed with its own instance when the one above is removed', async () => {
    const { user } = await open()
    await user.type(instanceId(1), '-abc')

    fireEvent.click(screen.getByRole('button', { name: 'Remove wa-second' }))
    expect(instanceId(0).value).toBe('tg-second-abc')
    await user.tab()

    await waitFor(async () => expect((await lastSaved()).connectors.instances!.map((i) => i.id)).toEqual(['tg-second-abc']))
  })
})
