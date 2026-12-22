import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleStatusWire } from '@/lib/google-calendar-api'
import { preloadDialogPopup } from '@/components/ui/dialog'
import { CalendarSettingsSection } from '../calendar/calendar-section'

const calls = vi.hoisted(() => ({
  getCalendarSettings: vi.fn(),
  enableCalendar: vi.fn(),
  disableCalendar: vi.fn(),
  getGoogleStatus: vi.fn(),
  startGoogle: vi.fn(),
  finishGoogle: vi.fn(),
  patchGoogle: vi.fn(),
  syncGoogle: vi.fn(),
  disconnectGoogle: vi.fn(),
}))
// Which account is the operator has its own suite (operator-account.test.tsx) and a query client of its own.
vi.mock('../calendar/operator-account', () => ({ OperatorAccountSection: () => null }))
vi.mock('@/lib/google-calendar-api', () => calls)
vi.mock('@/lib/api', () => ({ api: { getDepartments: vi.fn().mockResolvedValue({ departments: [{ slug: 'home', selectable: true }] }) } }))

const DISCONNECTED: GoogleStatusWire = {
  connected: false, status: null, lastSyncAt: null, lastError: null, readCalendars: [], hideTitles: false,
  todoRules: {}, clientConfigured: true,
}
const CONNECTED: GoogleStatusWire = {
  connected: true, account: 'someone@example.com', status: 'ok', lastSyncAt: '2026-01-05T10:00:00.000Z', lastError: null,
  calendars: [{ id: 'main', name: 'Work', primary: true, owned: true }, { id: 'side', name: 'Home', primary: false, owned: true }],
  readCalendars: [{ id: 'main', name: 'Work' }], hideTitles: false, todoRules: {}, clientConfigured: true,
}

const onSaveClient = vi.fn()
let queries: QueryClient

function show(status: GoogleStatusWire, { enabled = true } = {}) {
  calls.getCalendarSettings.mockResolvedValue({ owner: '@operator', enabled })
  calls.getGoogleStatus.mockResolvedValue(status)
  queries = new QueryClient()
  // As the calendar's tab leaves it while it is open behind this page.
  queries.setQueryData(['work-items', 'calendar'], {})
  return render(<QueryClientProvider client={queries}><CalendarSettingsSection client={{}} onSaveClient={onSaveClient} savedKey={false} /></QueryClientProvider>)
}

const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))

describe('Settings, the Google calendar', () => {
  // The popup is a chunk of its own: in the tree before a test opens it.
  beforeAll(async () => { await preloadDialogPopup() })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    for (const call of [calls.enableCalendar, calls.disableCalendar, calls.finishGoogle, calls.patchGoogle, calls.syncGoogle, calls.disconnectGoogle]) {
      call.mockResolvedValue({})
    }
  })

  it('turns a switched-off calendar on', async () => {
    show(DISCONNECTED, { enabled: false })

    await press('Turn calendar on')

    await waitFor(() => expect(calls.enableCalendar).toHaveBeenCalled())
    await waitFor(() => expect(queries.getQueryState(['work-items', 'calendar'])?.isInvalidated).toBe(true))
  })

  it('turns a calendar off only once what stops has been confirmed', async () => {
    show(DISCONNECTED)

    await press('Turn calendar off')
    const dialog = await screen.findByRole('dialog', { name: 'Turn calendar off' })
    expect(dialog.textContent).toContain('Nothing is deleted.')
    expect(dialog.textContent).toContain('No work is planned or moved, and Google Calendar is not synced.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(calls.disableCalendar).not.toHaveBeenCalled()

    await press('Turn calendar off')
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Turn calendar off' })).getByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(calls.disableCalendar).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(queries.getQueryState(['work-items', 'calendar'])?.isInvalidated).toBe(true))
  })

  it('says in the dialog why the calendar could not be turned off', async () => {
    calls.disableCalendar.mockRejectedValue(new Error('The gateway said no'))
    show(DISCONNECTED)

    await press('Turn calendar off')
    const dialog = await screen.findByRole('dialog', { name: 'Turn calendar off' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The gateway said no')
    expect(queries.getQueryState(['work-items', 'calendar'])?.isInvalidated).toBe(false)
  })

  it('asks for a client before it offers to connect, and saves what is typed', async () => {
    show({ ...DISCONNECTED, clientConfigured: false })

    fireEvent.change(await screen.findByRole('textbox', { name: 'Client ID' }), { target: { value: ' my-client ' } })
    expect(screen.queryByRole('button', { name: 'Connect Google' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'shh' } })
    await press('Save client')

    expect(onSaveClient).toHaveBeenCalledWith({ clientId: 'my-client', clientSecret: 'shh' })
    expect((screen.getByLabelText('Client secret') as HTMLInputElement).value).toBe('')
  })

  it('connects by opening Google and pasting the address back', async () => {
    calls.startGoogle.mockResolvedValue({ authUrl: 'https://accounts.example/consent', state: 's-1' })
    show(DISCONNECTED)

    await press('Connect Google')
    const link = await screen.findByRole('link', { name: 'Open Google' })
    expect([link.getAttribute('href'), link.getAttribute('target')]).toEqual(['https://accounts.example/consent', '_blank'])
    expect(screen.getByText(/app is unverified/).textContent).toMatch(/it is your own app\.$/)
    fireEvent.change(screen.getByRole('textbox', { name: 'Address from the browser bar' }), {
      target: { value: ' http://127.0.0.1:8123/cb?code=c&state=s-1 ' },
    })
    await press('Connect')

    await waitFor(() => expect(calls.finishGoogle).toHaveBeenCalledWith('s-1', 'http://127.0.0.1:8123/cb?code=c&state=s-1'))
  })

  it('keeps the pasted address and says why when Google refuses it', async () => {
    calls.startGoogle.mockResolvedValue({ authUrl: 'https://accounts.example/consent', state: 's-1' })
    calls.finishGoogle.mockRejectedValue(new Error('That address is from another attempt'))
    show(DISCONNECTED)

    await press('Connect Google')
    fireEvent.change(await screen.findByRole('textbox', { name: 'Address from the browser bar' }), { target: { value: 'nonsense' } })
    await press('Connect')

    expect((await screen.findByRole('alert')).textContent).toBe('That address is from another attempt')
    expect((screen.getByRole('textbox', { name: 'Address from the browser bar' }) as HTMLInputElement).value).toBe('nonsense')
    // An attempt that has gone stale is replaced by a new one, with its own link.
    calls.startGoogle.mockResolvedValue({ authUrl: 'https://accounts.example/consent-2', state: 's-2' })
    await press('Start again')
    await waitFor(() => expect(screen.getByRole('link', { name: 'Open Google' }).getAttribute('href')).toBe('https://accounts.example/consent-2'))
  })

  it('says in words that consent has gone, with the way back', async () => {
    show({ ...CONNECTED, status: 'auth_expired', calendars: undefined, lastError: 'Google no longer accepts this connection' })

    expect(await screen.findByText('Reconnect needed')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Google access has expired or was removed. Reconnect to go on syncing.')
    expect(screen.getByRole('button', { name: 'Reconnect Google' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the account and when it last synced, and syncs on request', async () => {
    show(CONNECTED)

    expect(await screen.findByText('someone@example.com')).toBeTruthy()
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.getByText(/^Last synced /)).toBeTruthy()
    await press('Sync now')

    await waitFor(() => expect(calls.syncGoogle).toHaveBeenCalled())
  })

  it('sends the whole choice of calendars when one changes', async () => {
    show(CONNECTED)

    const home = await screen.findByRole('radiogroup', { name: 'Home: how to use this calendar' })
    expect(within(home).getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(home).getByRole('radio', { name: 'Ignore' }))

    await waitFor(() => expect(calls.patchGoogle).toHaveBeenCalledWith({ readCalendars: [{ id: 'main' }, { id: 'side', ignore: true }] }))
  })

  it('hides titles on request', async () => {
    show(CONNECTED)

    fireEvent.click(await screen.findByRole('switch', { name: 'Hide Todo titles in Google' }))

    await waitFor(() => expect(calls.patchGoogle).toHaveBeenCalledWith({ hideTitles: true }))
  })

  it('adds and removes what makes an event a Todo', async () => {
    show({ ...CONNECTED, todoRules: { calendars: ['side'], titleTag: null, board: null } })

    await press('Delete rule: Home')
    await waitFor(() => expect(calls.patchGoogle).toHaveBeenLastCalledWith({ todoRules: { calendars: [], titleTag: null, board: null } }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Words in the title' }), { target: { value: ' [todo] ' } })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false))
    await press('Add')

    await waitFor(() => expect(calls.patchGoogle).toHaveBeenLastCalledWith({ todoRules: { calendars: ['side'], titleTag: '[todo]', board: null } }))
  })

  it('takes no second rule change while one is being saved', async () => {
    let saved = () => {}
    calls.patchGoogle.mockReturnValue(new Promise<void>((resolve) => { saved = resolve }))
    show(CONNECTED)

    const add = await screen.findByRole('combobox', { name: 'Add a calendar' })
    fireEvent.change(add, { target: { value: 'side' } })

    await waitFor(() => expect(add.matches(':disabled')).toBe(true))
    expect(screen.getByRole('combobox', { name: 'New Todos go to' }).matches(':disabled')).toBe(true)
    saved()
    await waitFor(() => expect(add.matches(':disabled')).toBe(false))
  })

  it.each([[false], [true]])('disconnects, deleting the calendar from Google only when asked (%s)', async (deleteCalendar) => {
    show(CONNECTED)

    await press('Disconnect')
    const dialog = await screen.findByRole('dialog', { name: 'Disconnect Google Calendar' })
    if (deleteCalendar) fireEvent.click(within(dialog).getByRole('switch', { name: 'Also delete the Hundredfold calendar from Google' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }))

    await waitFor(() => expect(calls.disconnectGoogle).toHaveBeenCalledWith(deleteCalendar))
  })

  it('offers another go when the settings cannot be read', async () => {
    calls.getCalendarSettings.mockRejectedValue(new Error('gateway unreachable'))
    calls.getGoogleStatus.mockResolvedValue(DISCONNECTED)
    render(<CalendarSettingsSection client={{}} onSaveClient={onSaveClient} savedKey={false} />)

    expect((await screen.findByRole('alert')).textContent).toContain('gateway unreachable')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })
})
