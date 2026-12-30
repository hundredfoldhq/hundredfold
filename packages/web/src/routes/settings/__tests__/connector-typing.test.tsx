import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'
import { CONFIG_COMMIT_DEBOUNCE_MS } from '../use-config-commit'
import { renderSettingsAt } from './settings-sections-support'
import { registerNoticeSink } from '@/lib/notices'

/* The connector fields, typed one key at a time as a person does it. A list or an ID is
 * only right once it is finished, so what is checked is both what gets written at the
 * end and that nothing half typed was written on the way there. */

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
    setOperatorName: vi.fn(), setPortalEmoji: vi.fn(),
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
    instances?: Array<{ id: string; allowFrom?: unknown; storedId?: unknown }>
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

/** The connectors' own Reload, beside Add Instance. */
const reloadConnectors = () => screen.getByRole('button', { name: 'Add Instance' }).previousElementSibling as HTMLElement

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

  it('says under which id each instance is stored, before and after a rename is written', async () => {
    const { user } = await open()

    await user.type(instanceId(0), '-abc{Enter}')
    expect((await lastSaved()).connectors.instances!.map((i) => i.storedId)).toEqual(['wa-second', 'tg-second'])

    await user.type(instanceId(0), '-d{Enter}')
    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalledTimes(2))
    expect((await lastSaved()).connectors.instances![0]).toMatchObject({ id: 'wa-second-abc-d', storedId: 'wa-second-abc' })
  })

  it('adds an instance as a new one, under an id no other has', async () => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { instances: [{ id: 'discord-2', type: 'discord' }] } }, revision: 'rev-1' })
    const { user } = await open()

    await user.click(screen.getByRole('button', { name: 'Add Instance' }))

    expect((await lastSaved()).connectors.instances!.map((i) => [i.id, i.storedId])).toEqual([['discord-2', 'discord-2'], ['discord-3', null]])
  })

  it('shows a refusal beside the instance it names, and keeps what was typed', async () => {
    apiMocks.updateConfig.mockRejectedValue(Object.assign(new Error('Nothing was saved: enter its token again.'), { instanceId: 'tg-second-x' }))
    const { user } = await open()

    await user.type(instanceId(1), '-x{Enter}')

    expect((await screen.findByRole('alert')).textContent).toBe('Nothing was saved: enter its token again.')
    expect(instanceId(1).value).toBe('tg-second-x')
  })

  it('does not show another failure beside an instance that has no id', async () => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { instances: [{ type: 'discord' }] } }, revision: 'rev-1' })
    apiMocks.updateConfig.mockRejectedValue(new Error('disk full'))
    const { user } = await open()

    await user.type(slackUsers(), 'U1{Enter}')

    await screen.findByText('Failed to save: disk full')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('writes the removal of the last instance, and each value that is cleared', async () => {
    const instance = { id: 'only', type: 'discord', employee: 'helper', guildId: 'g', channelId: 'c' }
    apiMocks.getOrg.mockResolvedValue({ employees: ['helper'] })
    apiMocks.getConfig.mockResolvedValue({
      config: { connectors: { discord: { guildId: 'g', channelId: 'c' }, whatsapp: { authDir: 'a' }, instances: [instance] } },
      revision: 'rev-1',
    })
    const { user } = await open()

    for (const name of ['Guild ID', 'Channel ID']) {
      for (const field of screen.getAllByRole('textbox', { name })) await user.clear(field)
    }
    await user.clear(screen.getByRole('textbox', { name: 'Auth Directory' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'only agent' }), '')
    await waitFor(async () => {
      const { connectors } = await lastSaved()
      expect(connectors).toMatchObject({ discord: { guildId: null, channelId: null }, whatsapp: { authDir: null } })
      expect(connectors.instances![0]).toMatchObject({ employee: null, guildId: null, channelId: null })
    }, { timeout: 3000 })

    await user.click(screen.getByRole('button', { name: 'Remove only' }))
    await waitFor(async () => expect((await lastSaved()).connectors.instances).toEqual([]), { timeout: 3000 })
  })

  it('writes a cleared instance Auth Directory', async () => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { instances: [{ id: 'only', type: 'whatsapp', authDir: 'a' }] } }, revision: 'rev-1' })
    const { user } = await open()

    // The top-level WhatsApp row and the instance's own.
    await user.clear(screen.getAllByRole('textbox', { name: 'Auth Directory' })[1]!)

    expect((await lastSaved()).connectors.instances![0]).toMatchObject({ authDir: null })
  })

  // An emptied list lets anyone message the bot, so a slip of the keyboard must not become one.
  it.each([
    ['a space where a comma was meant', ' 222'],
    ['a group chat ID', '{Backspace>3}-1001234567890'],
    ['a number too long to be exact', ', 99999999999999999999'],
  ])('writes nothing for %s in either Telegram list, and says why', async (_slip, keys) => {
    apiMocks.getConfig.mockResolvedValue({
      config: { connectors: { telegram: { allowFrom: [111] }, instances: [{ id: 'tg-second', type: 'telegram', allowFrom: [111] }] } },
      revision: 'rev-1',
    })
    const { user } = await open()

    for (const field of telegramIds()) {
      await user.type(field, keys)
      const typed = field.value
      await user.tab()
      expect(field.value).toBe(typed)
    }
    await pastTheDebounce()

    expect(screen.getAllByRole('alert')).toHaveLength(2)
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()
  })

  it('reloads connectors only once what was typed has been written', async () => {
    let written = () => {}
    apiMocks.updateConfig.mockReturnValue(new Promise((resolve) => { written = () => resolve({ revision: 'rev-2' }) }))
    apiMocks.reloadConnectors.mockResolvedValue({ started: [], stopped: [], errors: [] })
    const { user } = await open()

    await user.type(slackUsers(), 'U1')
    await user.click(reloadConnectors())
    expect(apiMocks.updateConfig).toHaveBeenCalledTimes(1)
    await pastTheDebounce()
    expect(apiMocks.reloadConnectors).not.toHaveBeenCalled()

    written()
    await waitFor(() => expect(apiMocks.reloadConnectors).toHaveBeenCalledTimes(1))
  })

  it('does not reload connectors when the change before it was refused', async () => {
    apiMocks.updateConfig.mockRejectedValue(new Error('disk full'))
    const said = vi.fn()
    registerNoticeSink(said)
    const { user } = await open()

    await user.type(slackUsers(), 'U1')
    await user.click(reloadConnectors())

    await waitFor(() => expect(said).toHaveBeenCalledWith(expect.objectContaining({ title: 'Not reloaded: the last change was not saved' })))
    expect(apiMocks.reloadConnectors).not.toHaveBeenCalled()
  })

  const ANYONE = 'Empty: anyone can message this bot.'
  const DISCORD = 'Empty: anyone can message this bot, unless Guild ID or Channel ID limits it.'
  const SELF = 'Empty: only your own note-to-self chat can message this bot.'
  /** Every allow list on the page, in order: the four top-level rows, then one instance of each app. */
  const LISTS = [
    { list: 'Slack', note: ANYONE, stored: 'U1' },
    { list: 'Discord', note: DISCORD, stored: 'D1' },
    { list: 'Telegram', note: ANYONE, stored: '111' },
    { list: 'WhatsApp', note: SELF, stored: 'W1' },
    { list: 'Discord instance', note: DISCORD, stored: 'D2' },
    { list: 'Telegram instance', note: ANYONE, stored: '222' },
    { list: 'WhatsApp instance', note: SELF, stored: 'W2' },
    { list: 'Slack instance', note: ANYONE, stored: 'U2' },
  ]
  const allowLists = () => screen.getAllByRole('textbox', { name: /^(Allowed Users|Allow From.*)$/ }) as HTMLInputElement[]
  /** The line under a field, if there is one. */
  const under = (field: HTMLElement) => field.parentElement!.querySelector('p')?.textContent

  function serveLists(filled: boolean) {
    const list = <T,>(entry: T) => (filled ? { allowFrom: [entry] } : {})
    apiMocks.getConfig.mockResolvedValue({
      config: {
        connectors: {
          slack: list('U1'), discord: list('D1'), telegram: list(111), whatsapp: list('W1'),
          instances: [
            { id: 'dc', type: 'discord', ...list('D2') },
            { id: 'tg', type: 'telegram', ...list(222) },
            { id: 'wa', type: 'whatsapp', ...list('W2') },
            { id: 'sl', type: 'slack', ...list('U2') },
          ],
        },
      },
      revision: 'rev-1',
    })
  }

  it('says what an empty allow list means, for each app, before anything is typed', async () => {
    serveLists(false)
    await open()

    expect(allowLists().map(under)).toEqual(LISTS.map((l) => l.note))
  })

  it('says it again as soon as a list is cleared', async () => {
    serveLists(true)
    const { user } = await open()
    expect(allowLists().map(under)).toEqual(LISTS.map(() => undefined))

    for (const [index, { note }] of LISTS.entries()) {
      await user.clear(allowLists()[index]!)
      expect(under(allowLists()[index]!)).toBe(note)
    }
  })

  it.each([['whitespace', '   '], ['commas', ' , ,']])('does not save %s as an empty list', async (_what, keys) => {
    serveLists(true)
    const { user } = await open()

    for (const [index, { stored }] of LISTS.entries()) {
      await user.clear(allowLists()[index]!)
      await user.type(allowLists()[index]!, keys)
      await user.tab()
      expect(under(allowLists()[index]!), stored).toMatch(/^Not saved/)
    }
    await pastTheDebounce()

    // Clearing on the way there is a draft too, so nothing at all was written.
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()
  })

  it('says an instance stored without an id is under none, before and after it is named', async () => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { instances: [{ type: 'discord' }] } }, revision: 'rev-1' })
    const { user } = await open()

    await user.click(screen.getByRole('switch', { name: 'Ignore old Slack messages on boot' }))
    expect((await lastSaved()).connectors.instances![0]!.storedId).toBeNull()

    await user.click(screen.getByRole('switch', { name: 'Ignore old Slack messages on boot' }))
    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalledTimes(2))
    expect((await lastSaved()).connectors.instances![0]!.storedId).toBeNull()

    await user.type(instanceId(0), 'named{Enter}')
    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalledTimes(3))
    expect((await lastSaved()).connectors.instances![0]).toMatchObject({ id: 'named', storedId: null })
  })

  // A config file may hold the list as YAML or as one comma-separated string; Slack reads both.
  it.each([['a list', ['U1', 'U2']], ['one string', 'U1, U2']])('shows a Slack instance its allowed users written as %s, and keeps them through another save', async (_as, allowFrom) => {
    apiMocks.getConfig.mockResolvedValue({ config: { connectors: { instances: [{ id: 'sl', type: 'slack', allowFrom }] } }, revision: 'rev-1' })
    const { user } = await open()

    const field = screen.getAllByRole('textbox', { name: 'Allowed Users' })[1] as HTMLInputElement
    expect(field.value).toBe('U1, U2')
    await user.click(field)
    await user.tab()
    await user.click(screen.getByRole('switch', { name: 'Ignore old Slack messages on boot' }))

    expect((await lastSaved()).connectors.instances![0]!.allowFrom).toEqual(allowFrom)
  })
})
