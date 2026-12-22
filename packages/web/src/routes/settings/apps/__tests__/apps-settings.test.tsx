import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appRow } from '@/apps/__tests__/fixtures'
import type { AppSettings } from '@/apps/types'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  setEnabled: vi.fn(),
  settings: vi.fn(),
  saveSettings: vi.fn(),
  deleteData: vi.fn(),
  reveal: vi.fn(),
}))
vi.mock('@/apps/api', () => {
  class AppsApiError extends Error {
    constructor(message: string, readonly status: number, readonly key?: string) {
      super(message)
    }
  }
  return { appsApi: api, AppsApiError }
})
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))

import { AppsApiError } from '@/apps/api'
import AppsSettingsPage from '../page'
import { draftOf, valuesOf } from '../settings-form'

const SETTINGS: AppSettings = {
  schema: {
    printerUrl: { type: 'url', label: 'Label printer address', help: 'Where the background task checks the printer', default: '' },
    batch: { type: 'number', label: 'Batch size', min: 1, max: 20, default: 4 },
    quiet: { type: 'boolean', label: 'Quiet hours', default: false },
    token: { type: 'secret', label: 'API token', help: 'For the printer' },
    other: { type: 'secret', label: 'From the environment' },
  },
  values: { printerUrl: 'http://printer.local', batch: 6, quiet: true, token: { set: true }, other: { set: true, envRef: '${PRINTER_TOKEN}' } },
}

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><AppsSettingsPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset()
  api.list.mockResolvedValue([
    appRow('meal-prep', { name: 'Meal prep', version: '0.1.0', hasSettings: true, background: { state: 'running', restarts: 0 }, warnings: ['shared.list("steps") is never read'] }),
    appRow('broken', { name: 'Broken', status: 'error', error: 'app.tsx:3:5: Unexpected "}"', build: undefined }),
    appRow('quiet-one', { name: 'Quiet one', enabled: false, status: 'disabled' }),
    appRow('flaky', { name: 'Flaky', background: { state: 'given-up', restarts: 5, error: 'ECONNREFUSED' } }),
  ])
  api.settings.mockResolvedValue(SETTINGS)
})

describe('Settings › Apps', () => {
  it('lists every app with its status, why it failed, its warnings and its background task', async () => {
    mount()
    expect(await screen.findByTestId('app-row-meal-prep')).toBeTruthy()
    expect(screen.getByTestId('app-status-meal-prep').textContent).toBe('Running')
    expect(screen.getByTestId('app-status-broken').textContent).toBe('Error')
    expect(screen.getByTestId('app-status-quiet-one').textContent).toBe('Off')
    expect(screen.getByTestId('app-error-broken').textContent).toContain('Unexpected "}"')
    expect(screen.getByTestId('app-warning-meal-prep').textContent).toContain('never read')
    expect(screen.getByTestId('app-background-meal-prep').textContent).toBe('Background task running')
    expect(screen.getByTestId('app-background-flaky').textContent).toContain('gave up')
    expect(screen.getByText('v0.1.0')).toBeTruthy()
  })

  it('turns an app on or off, and says so when the gateway refuses', async () => {
    api.setEnabled.mockRejectedValueOnce(new Error('the gateway answered 403'))
    mount()
    const row = await screen.findByTestId('app-row-quiet-one')
    fireEvent.click(within(row).getByRole('switch', { name: 'Turn on Quiet one' }))
    await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith('quiet-one', true))
    expect((await screen.findByTestId('apps-action-error')).textContent).toContain('403')
  })

  it('opens the app\'s folder', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Open the Meal prep folder' }))
    await waitFor(() => expect(api.reveal).toHaveBeenCalledWith('meal-prep'))
  })

  it('asks before deleting an app\'s data, and then deletes it', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the data of Meal prep' }))
    expect(api.deleteData).not.toHaveBeenCalled()
    const confirm = screen.getByText('Delete everything Meal prep stored?').parentElement!
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete data' }))
    await waitFor(() => expect(api.deleteData).toHaveBeenCalledWith('meal-prep'))
  })

  it('shows the empty state with nothing installed', async () => {
    api.list.mockResolvedValue([])
    mount()
    expect(await screen.findByTestId('apps-empty')).toBeTruthy()
  })
})

describe('an app\'s settings form', () => {
  async function openForm() {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the settings of Meal prep' }))
    return screen.findByTestId('app-settings-meal-prep')
  }

  it('is drawn from the schema, only for an app that declares settings', async () => {
    const form = await openForm()
    expect(within(form).getByLabelText(/Label printer address/)).toHaveProperty('value', 'http://printer.local')
    expect(within(form).getByLabelText(/Batch size/)).toHaveProperty('value', '6')
    expect((within(form).getByRole('switch', { name: 'Quiet hours' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByRole('button', { name: /settings of Broken/ })).toBeNull()
  })

  it('shows a secret as set or not, and never fills it in', async () => {
    const form = await openForm()
    const token = within(form).getByLabelText(/API token/) as HTMLInputElement
    expect(token.type).toBe('password')
    expect(token.value).toBe('')
    expect(within(form).getByText(/Set\. Leave empty to keep it/)).toBeTruthy()
    expect(within(form).getByText(/Set, from \$\{PRINTER_TOKEN\}/)).toBeTruthy()
    expect(form.innerHTML).not.toContain('secret-value')
  })

  it('saves what changed, keeping a secret left empty', async () => {
    api.saveSettings.mockResolvedValue({ ...SETTINGS, values: { ...SETTINGS.values, batch: 8 } })
    const form = await openForm()
    fireEvent.change(within(form).getByLabelText(/Batch size/), { target: { value: '8' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalled())
    const [id, values] = api.saveSettings.mock.calls[0]!
    expect(id).toBe('meal-prep')
    expect(values).toEqual({ printerUrl: 'http://printer.local', batch: 8, quiet: true })
    expect('token' in values).toBe(false)
    expect(await within(form).findByRole('status')).toHaveProperty('textContent', 'Saved')
  })

  it('still says it saved once the stored values have changed, and takes up the new ones', async () => {
    const next = { ...SETTINGS, values: { ...SETTINGS.values, batch: 12 } }
    api.saveSettings.mockResolvedValue(next)
    const form = await openForm()
    fireEvent.change(within(form).getByLabelText(/Batch size/), { target: { value: '12' } })
    fireEvent.change(within(form).getByLabelText(/API token/), { target: { value: 'new-token' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    expect(await within(form).findByRole('status')).toHaveProperty('textContent', 'Saved')
    expect((within(form).getByLabelText(/Batch size/) as HTMLInputElement).value).toBe('12')
    expect((within(form).getByLabelText(/API token/) as HTMLInputElement).value).toBe('')
    expect(screen.getByTestId('app-settings-meal-prep')).toBe(form)
  })

  it('sends a secret only when one is typed', async () => {
    api.saveSettings.mockResolvedValue(SETTINGS)
    const form = await openForm()
    fireEvent.change(within(form).getByLabelText(/API token/), { target: { value: 'new-token' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalled())
    expect(api.saveSettings.mock.calls[0]![1]).toMatchObject({ token: 'new-token' })
  })

  it('shows a refusal with the key it names, above the form and beside its field, and keeps what was typed', async () => {
    api.saveSettings.mockRejectedValue(new AppsApiError('must be a URL', 400, 'printerUrl'))
    const form = await openForm()
    const field = within(form).getByLabelText(/Label printer address/)
    fireEvent.change(field, { target: { value: 'not a url' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    const refusal = await screen.findByTestId('app-settings-refusal-meal-prep')
    expect(refusal.textContent).toBe('printerUrl: must be a URL')
    expect(form.querySelector('[data-setting="printerUrl"]')!.textContent).toContain('printerUrl: must be a URL')
    expect(form.querySelector('[data-setting="batch"]')!.textContent).not.toContain('must be a URL')
    expect((within(form).getByLabelText(/Label printer address/) as HTMLInputElement).value).toBe('not a url')
  })

  it('shows a refusal that names no key as the gateway worded it', async () => {
    api.saveSettings.mockRejectedValue(new AppsApiError('the gateway answered 403', 403))
    const form = await openForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    expect((await screen.findByTestId('app-settings-refusal-meal-prep')).textContent).toBe('the gateway answered 403')
  })
})

describe('settings written as environment references', () => {
  const references = { printerUrl: '${PRINTER_URL}', batch: '${BATCH}', quiet: '${QUIET}' }

  async function openForm() {
    api.settings.mockResolvedValue({ ...SETTINGS, values: references })
    api.saveSettings.mockResolvedValue({ ...SETTINGS, values: references })
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the settings of Meal prep' }))
    return screen.findByTestId('app-settings-meal-prep')
  }

  const save = async (form: HTMLElement) => {
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalled())
    return api.saveSettings.mock.calls[0]![1]
  }

  it('shows each one, and a save sends them back as they were', async () => {
    const form = await openForm()
    expect(within(form).getByLabelText(/Label printer address/)).toHaveProperty('value', '${PRINTER_URL}')
    expect(within(form).getByLabelText(/Batch size/)).toHaveProperty('value', '${BATCH}')
    expect(within(form).getByText('Set from ${QUIET}. Using the switch replaces that.')).toBeTruthy()
    expect(await save(form)).toEqual(references)
  })

  it('replaces one that is changed, and sends text that is no number for the gateway to refuse', async () => {
    const form = await openForm()
    fireEvent.click(within(form).getByRole('switch', { name: 'Quiet hours' }))
    expect(within(form).queryByText(/Set from/)).toBeNull()
    fireEvent.change(within(form).getByLabelText(/Batch size/), { target: { value: 'many' } })
    expect(await save(form)).toEqual({ printerUrl: '${PRINTER_URL}', batch: 'many', quiet: true })
  })
})

describe('the form\'s draft and its body', () => {
  it('starts from the stored value, else the default, and leaves every secret empty', () => {
    const draft = draftOf({ schema: SETTINGS.schema, values: { quiet: true } })
    expect(draft).toEqual({ printerUrl: '', batch: '4', quiet: true, token: '', other: '' })
  })

  it('leaves a blank number out and sends a changed one as a number', () => {
    const draft = { ...draftOf(SETTINGS), batch: '' }
    expect(valuesOf(SETTINGS.schema, draft)).not.toHaveProperty('batch')
    expect(valuesOf(SETTINGS.schema, { ...draft, batch: '12' })).toMatchObject({ batch: 12 })
    // The gateway refuses "" as a URL, and with it the whole save; left out, the setting is cleared.
    expect(valuesOf(SETTINGS.schema, { ...draft, printerUrl: '  ' })).not.toHaveProperty('printerUrl')
  })
})
