import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'

/* The auto-archive setting (sessions.archiveOnDone): in the Sessions section, on unless the config says false,
 * and written like every other setting. */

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

const ARCHIVE = { name: 'Archive sessions when a Todo is done' }

function served(config: Record<string, unknown>) {
  apiMocks.getConfig.mockResolvedValue({ config, revision: 'rev-1' })
}

async function renderSettings() {
  render(<MemoryRouter initialEntries={['/settings/sessions']}><SettingsPage /></MemoryRouter>)
  return (await screen.findByRole('switch', ARCHIVE)) as HTMLInputElement
}

beforeEach(() => {
  vi.clearAllMocks()
  apiMocks.updateConfig.mockResolvedValue({ revision: 'rev-2' })
  apiMocks.getOrg.mockResolvedValue({ employees: [] })
})

describe('the archive-when-done setting', () => {
  it('is on by default, when the config says nothing about it', async () => {
    served({ logging: { level: 'info' } })
    expect((await renderSettings()).checked).toBe(true)
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()
  })

  it('is on by default when the sessions block exists without the key', async () => {
    served({ sessions: { interruptOnNewMessage: true } })
    expect((await renderSettings()).checked).toBe(true)
  })

  it('reads a stored false back as off', async () => {
    served({ sessions: { archiveOnDone: false } })
    expect((await renderSettings()).checked).toBe(false)
  })

  it('writes false when turned off, keeping the rest of the sessions block and the revision it was read with', async () => {
    served({ sessions: { interruptOnNewMessage: true } })
    fireEvent.click(await renderSettings())

    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalledTimes(1))
    const [document, revision] = apiMocks.updateConfig.mock.calls[0]
    expect((document as any).sessions).toEqual({ interruptOnNewMessage: true, archiveOnDone: false })
    expect(revision).toBe('rev-1')
  })

  it('writes true when turned back on', async () => {
    served({ sessions: { archiveOnDone: false } })
    fireEvent.click(await renderSettings())

    await waitFor(() => expect(apiMocks.updateConfig).toHaveBeenCalledTimes(1))
    expect((apiMocks.updateConfig.mock.calls[0][0] as any).sessions.archiveOnDone).toBe(true)
  })
})
