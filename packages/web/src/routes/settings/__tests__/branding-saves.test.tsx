import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSettings, saveSettings } from '@/lib/settings'
import { SettingsProvider } from '@/routes/settings-provider'
import SettingsPage from '../page'
import { CONFIG_COMMIT_DEBOUNCE_MS } from '../use-config-commit'

/* Branding writes config.yaml by a route of its own, under the same open page as the
 * autosave. So the page runs here against a gateway that holds one file and refuses a
 * stale revision, the way the real one does (gateway/__tests__/config-revision-api.test.ts). */

type Doc = Record<string, any>

const gateway = vi.hoisted(() => ({
  file: {} as Record<string, any>,
  /** Moves with every write, by a page or by hand. */
  version: 1,
  loads: true,
  /** The next Branding save fails with this, and the file stays as it was. */
  brandingError: null as string | null,
  /** The next save of the whole document fails with this. */
  documentError: null as string | null,
  writes: [] as Array<{ path: string; body: Record<string, any>; status: number }>,
  /** While set, a write waits for it before it lands. */
  hold: null as Promise<void> | null,
}))

const UNLOADABLE = { error: 'config.yaml did not load', code: 'CONFIG_CONFLICT', remedy: 'Fix config.yaml.' }
const CONFLICT = { error: 'config.yaml changed on disk', code: 'CONFIG_CONFLICT', remedy: 'Reload the config.' }

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  authFetch: vi.fn(async (path: string, init?: RequestInit) => {
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
      status,
      headers: { 'X-Hundredfold-Config-Revision': `rev-${gateway.version}` },
    })
    const method = init?.method ?? 'GET'
    if (method === 'GET' && path === '/api/config') return answer(gateway.file)
    if (method === 'GET' && path === '/api/onboarding') return answer({ onboarded: true, ...gateway.file.portal })
    if (method === 'GET') return answer({})

    const body = JSON.parse(String(init?.body))
    await gateway.hold
    if (gateway.brandingError && path === '/api/onboarding') {
      const error = gateway.brandingError
      gateway.brandingError = null
      return answer({ error }, 500)
    }
    if (gateway.documentError && path === '/api/config') {
      const error = gateway.documentError
      gateway.documentError = null
      return answer({ error }, 500)
    }
    const sent = new Headers(init?.headers).get('X-Hundredfold-Config-Revision')
    const refusal = !gateway.loads ? UNLOADABLE : sent && sent !== `rev-${gateway.version}` ? CONFLICT : null
    gateway.writes.push({ path, body, status: refusal ? 409 : 200 })
    if (refusal) return answer(refusal, 409)

    gateway.version += 1
    if (path === '/api/onboarding') {
      const portal = Object.fromEntries(Object.entries({ ...gateway.file.portal, ...body }).filter(([, value]) => value))
      gateway.file = { ...gateway.file, portal }
      return answer({ status: 'ok', portal })
    }
    gateway.file = { ...gateway.file, ...body }
    return answer({ status: 'ok' })
  }),
}))
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/routes/providers', () => ({ useTheme: () => ({ theme: 'dark', setTheme: vi.fn() }) }))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))
vi.mock('@/hooks/use-features', () => ({ useFeatures: () => ({ data: undefined }) }))
vi.mock('@/components/ui/emoji-picker', () => ({
  EmojiPicker: ({ onSelect }: { onSelect: (emoji: string) => void }) => <button type="button" onClick={() => onSelect('🦊')}>pick fox</button>,
}))
vi.mock('@/components/auth/remote-access-panel', () => ({ RemoteAccessPanel: () => null }))
vi.mock('@/routes/auth-provider', () => ({
  useAuth: () => ({ authState: {}, devices: [], createPairingCode: vi.fn(), logout: vi.fn(), unpairDevice: vi.fn() }),
}))

function handEdit(change: (doc: Doc) => void) {
  const next = structuredClone(gateway.file)
  change(next)
  gateway.file = next
  gateway.version += 1
}

const portalName = () => screen.getByPlaceholderText('Hundredfold') as HTMLInputElement
const operatorName = () => screen.getByPlaceholderText('Your Name') as HTMLInputElement
const companyName = () => screen.getByPlaceholderText('Acme Labs') as HTMLInputElement
const prefix = () => screen.getByPlaceholderText('Optional, e.g. ACM') as HTMLInputElement
const language = () => screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement

async function openBranding() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsProvider>
        <MemoryRouter initialEntries={['/settings/branding']}><SettingsPage /></MemoryRouter>
      </SettingsProvider>
    </QueryClientProvider>,
  )
  await screen.findByPlaceholderText('Your Name')
}

function type(field: HTMLElement, value: string) {
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

async function toggleInterrupt() {
  fireEvent.click(screen.getByRole('link', { name: 'Sessions' }))
  fireEvent.click(await screen.findByRole('switch', { name: 'Interrupt on new message' }))
}

/** Long enough that a queued write, if there was one, would have gone out. */
const afterTheWindow = () => new Promise((resolve) => setTimeout(resolve, CONFIG_COMMIT_DEBOUNCE_MS + 200))

beforeEach(() => {
  localStorage.clear()
  gateway.file = {
    sessions: { interruptOnNewMessage: true },
    portal: { companyName: 'Example Company', portalName: 'Atlas', operatorName: 'Operator', language: 'Spanish' },
  }
  gateway.version = 1
  gateway.loads = true
  gateway.brandingError = null
  gateway.documentError = null
  gateway.writes = []
  gateway.hold = null
})

describe('a Branding save and then another setting', () => {
  it('writes both', async () => {
    await openBranding()
    type(portalName(), 'Borealis')
    await waitFor(() => expect(gateway.file.portal.portalName).toBe('Borealis'))
    await toggleInterrupt()

    await waitFor(() => expect(gateway.file.sessions.interruptOnNewMessage).toBe(false))
    // The second save is of the whole document, and it was loaded with the old name.
    expect(gateway.file.portal.portalName).toBe('Borealis')
    expect(gateway.writes.map((write) => write.status)).toEqual([200, 200])
  })

  it('writes both when the Branding save is still on its way', async () => {
    let land = () => {}
    gateway.hold = new Promise((resolve) => { land = resolve })
    await openBranding()
    type(portalName(), 'Borealis')
    await toggleInterrupt()
    await afterTheWindow()
    land()

    await waitFor(() => expect(gateway.file.sessions.interruptOnNewMessage).toBe(false))
    expect(gateway.file.portal.portalName).toBe('Borealis')
    expect(gateway.writes.map((write) => write.status)).toEqual([200, 200])
    // The section was left before its save landed, and the rest of the app still has the name.
    expect(loadSettings().portalName).toBe('Borealis')
  })

  it('counts the operator emoji as one', async () => {
    await openBranding()
    fireEvent.click(screen.getByLabelText('Choose operator emoji'))
    fireEvent.click(screen.getByText('pick fox'))
    await toggleInterrupt()

    await waitFor(() => expect(gateway.file.sessions.interruptOnNewMessage).toBe(false))
    expect(gateway.file.portal.operatorEmoji).toBe('🦊')
    expect(gateway.writes.map((write) => write.status)).toEqual([200, 200])
  })
})

describe('a Branding field left as it was', () => {
  it('writes nothing over an edit made by hand under the open page', async () => {
    await openBranding()
    handEdit((doc) => { Object.assign(doc.portal, { language: 'French', portalName: 'By Hand' }) })
    const onDisk = structuredClone(gateway.file)

    for (const field of [companyName(), prefix(), portalName(), operatorName(), language()]) {
      fireEvent.focus(field)
      fireEvent.blur(field)
    }
    await afterTheWindow()

    expect(gateway.writes).toEqual([])
    expect(gateway.file).toEqual(onDisk)
  })

  it('shows what the file holds, not what this browser last had', async () => {
    saveSettings({ ...loadSettings(), language: 'English', portalName: 'Stale', operatorName: 'Stale' })
    gateway.file.portal = { companyName: 'Example Company', operatorName: 'Operator', language: 'Esperanto' }
    await openBranding()

    expect(language().value).toBe('Esperanto')
    expect(operatorName().value).toBe('Operator')
    expect(portalName().value).toBe('')
    // The sidebar reads the name from browser storage.
    await waitFor(() => expect(loadSettings().portalName).toBeNull())
  })
})

describe('a field put back while its first save is on its way', () => {
  /** Holds every write until the returned function is called. */
  function holdWrites() {
    let land = () => {}
    gateway.hold = new Promise((resolve) => { land = resolve })
    return () => land()
  }

  it.each([
    ['portal name', portalName, 'Borealis', 'portalName', 'Atlas'],
    ['company name', companyName, 'Other Company', 'companyName', 'Example Company'],
    ['language', language, 'French', 'language', 'Spanish'],
  ])('leaves the file with the last %s', async (_label, field, other, key, original) => {
    await openBranding()
    const land = holdWrites()
    type(field(), other)
    type(field(), original)
    land()

    await waitFor(() => expect(gateway.writes).toHaveLength(2))
    expect(gateway.file.portal[key]).toBe(original)
    await waitFor(() => expect((loadSettings() as Doc)[key]).toBe(original))
    expect(field().value).toBe(original)
  })

  it('does so when the section was left and reopened in between', async () => {
    await openBranding()
    const land = holdWrites()
    type(portalName(), 'Borealis')
    fireEvent.click(screen.getByRole('link', { name: 'Sessions' }))
    await screen.findByRole('switch', { name: 'Interrupt on new message' })
    fireEvent.click(screen.getByRole('link', { name: 'Branding' }))
    await screen.findByPlaceholderText('Your Name')
    fireEvent.change(portalName(), { target: { value: 'Atla' } })
    type(portalName(), 'Atlas')
    land()

    await waitFor(() => expect(gateway.writes).toHaveLength(2))
    expect(gateway.file.portal.portalName).toBe('Atlas')
  })
})

describe('what a Branding save sends', () => {
  it('takes a cleared name out of the file', async () => {
    await openBranding()
    type(portalName(), '')

    await waitFor(() => expect(gateway.file.portal).not.toHaveProperty('portalName'))
  })

  it('saves a company name that needs a prefix along with that prefix', async () => {
    await openBranding()
    type(companyName(), 'Q7')
    expect(gateway.writes).toEqual([])
    type(prefix(), 'qsv')

    await waitFor(() => expect(gateway.file.portal).toMatchObject({ companyName: 'Q7', companyPrefix: 'QSV' }))
    expect(gateway.writes).toHaveLength(1)
  })
})

describe('a Branding save the gateway refuses', () => {
  it('says why, and leaves the typed name nowhere', async () => {
    await openBranding()
    await waitFor(() => expect(loadSettings().portalName).toBe('Atlas'))
    gateway.loads = false
    type(portalName(), 'Borealis')

    expect(await screen.findByText(UNLOADABLE.error)).toBeTruthy()
    expect(screen.getByText(UNLOADABLE.remedy)).toBeTruthy()
    expect(portalName().value).toBe('Atlas')
    expect(loadSettings().portalName).toBe('Atlas')
  })

  it('refuses one typed over an edit made by hand, and Reload shows that edit', async () => {
    await openBranding()
    handEdit((doc) => { doc.portal.portalName = 'By Hand' })
    type(portalName(), 'Borealis')
    fireEvent.click(await screen.findByRole('button', { name: 'Reload config' }))

    await waitFor(() => expect(portalName().value).toBe('By Hand'))
    expect(gateway.file.portal.portalName).toBe('By Hand')
    expect(screen.queryByText(CONFLICT.error)).toBeNull()
  })

  it('still says a save failed once the edit queued behind it has landed', async () => {
    await openBranding()
    let land = () => {}
    gateway.hold = new Promise((resolve) => { land = resolve })
    gateway.brandingError = 'disk full'
    type(portalName(), 'Borealis')
    await toggleInterrupt()
    await afterTheWindow()
    land()

    await waitFor(() => expect(gateway.file.sessions.interruptOnNewMessage).toBe(false))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Failed to save: disk full'))
  })

  it('does not say saved over a setting that was never written', async () => {
    await openBranding()
    gateway.documentError = 'read-only file'
    await toggleInterrupt()
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Failed to save: read-only file'))

    fireEvent.click(screen.getByRole('link', { name: 'Branding' }))
    type(await screen.findByPlaceholderText('Hundredfold'), 'Borealis')

    await waitFor(() => expect(gateway.file.portal.portalName).toBe('Borealis'))
    await afterTheWindow()
    expect(screen.getByRole('status').textContent).toBe('Failed to save: read-only file')
  })

  it('says saved when the save queued behind it was of the same field', async () => {
    await openBranding()
    let land = () => {}
    gateway.hold = new Promise((resolve) => { land = resolve })
    gateway.brandingError = 'disk full'
    type(portalName(), 'Borealis')
    type(portalName(), 'Cygnus')
    land()

    expect(await screen.findByText('Saved')).toBeTruthy()
    expect(gateway.file.portal.portalName).toBe('Cygnus')
  })
})
