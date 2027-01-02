import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsPage from '../page'

/**
 * The Voice section: the voice-mode fields only. A config that still carries a
 * retired `realtime` block must load, show nothing for it, and save cleanly.
 */

const apiMocks = vi.hoisted(() => ({
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  getOrg: vi.fn(),
  getVoiceConfig: vi.fn(),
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
  useAuth: () => ({ authState: {}, devices: [], createPairingCode: vi.fn(), logout: vi.fn(), unpairDevice: vi.fn() }),
}))

const STORED_KEY_SENTINEL = '***'
const STALE_REALTIME = { provider: 'openai', apiKey: STORED_KEY_SENTINEL, model: 'gpt-realtime' }

function renderSettings() {
  render(
    <MemoryRouter initialEntries={['/settings/voice']}>
      <SettingsPage />
    </MemoryRouter>,
  )
}

/** There is no Save button: an edit is what asks for a write. */
function save() {
  fireEvent.click(screen.getByRole('switch', { name: 'Voice mode sound cues' }))
}

beforeEach(() => {
  apiMocks.getConfig.mockResolvedValue({ config: { realtime: STALE_REALTIME }, revision: 'rev-1' })
  apiMocks.updateConfig.mockResolvedValue({ revision: 'rev-1' })
  apiMocks.getOrg.mockResolvedValue({ employees: [] })
  apiMocks.getVoiceConfig.mockResolvedValue({ enabled: false })
})

describe('the Voice section', () => {
  it('says that speaking is off and that the listening model is going, as the gateway reports them', async () => {
    apiMocks.getVoiceConfig.mockResolvedValue({ enabled: true, available: true, stt: { warning: 'The listening model is going.' }, tts: { off: 'Speaking is off.' } })
    renderSettings()

    expect(await screen.findByText('Speaking is off.')).not.toBeNull()
    expect(screen.getByText('The listening model is going.')).not.toBeNull()
  })

  it('changes what speaks without touching either setup', async () => {
    const voice = { enabled: true, tts: { provider: 'openai-compatible', baseUrl: 'http://speech.example', voice: 'af_heart' }, ming: { baseUrl: 'http://gpu.example' } }
    apiMocks.getConfig.mockResolvedValue({ config: { voice }, revision: 'rev-1' })
    renderSettings()

    const speaker = (await screen.findByRole('combobox', { name: 'What speaks in voice mode' })) as HTMLSelectElement
    expect(speaker.selectedOptions[0].textContent).toBe('Your own speech server')
    expect(screen.queryByRole('combobox', { name: 'Ming voice' })).toBeNull()
    fireEvent.change(speaker, { target: { value: 'ming' } })
    // Ming has a voice to choose, and no speed.
    fireEvent.change(await screen.findByRole('combobox', { name: 'Ming voice' }), { target: { value: 'UK_George' } })
    expect(screen.queryByRole('combobox', { name: 'Spoken reply speed' })).toBeNull()
    await waitFor(() =>
      expect(apiMocks.updateConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({ voice: { ...voice, tts: { ...voice.tts, provider: 'ming' }, ming: { ...voice.ming, voice: 'UK_George' } } }),
        expect.anything(),
      ),
    )
    fireEvent.change(speaker, { target: { value: 'openai-compatible' } })
    expect(await screen.findByRole('combobox', { name: 'Spoken reply speed' })).not.toBeNull()
  })

  it('offers Kokoro when no speech server is set up', async () => {
    renderSettings()
    const speaker = (await screen.findByRole('combobox', { name: 'What speaks in voice mode' })) as HTMLSelectElement
    expect([...speaker.options].map((option) => option.value)).toEqual(['local', 'ming'])
    expect(speaker.value).toBe('local')
  })

  it('shows the voice-mode fields and none of the retired realtime or orb fields', async () => {
    renderSettings()

    expect(await screen.findByRole('combobox', { name: 'Spoken reply speed' })).not.toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Voice provider' })).toBeNull()
    expect(screen.queryByLabelText('Voice API key')).toBeNull()
    expect(screen.queryByText('Stored')).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: /orb/i })).toBeNull()
    expect(screen.queryByRole('switch', { name: /talk orb/i })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Talk orb motion' })).toBeNull()
    for (const label of ['Talk Orb', 'Orb motion', 'Orb style', 'Provider', 'API key']) {
      expect(screen.queryByText(label, { exact: true })).toBeNull()
    }
    expect(screen.queryByText(/Talk Orb|speech-to-speech/)).toBeNull()
  })

  it('saves with a stale realtime block in the file, handing it back untouched', async () => {
    renderSettings()
    await screen.findByRole('combobox', { name: 'Spoken reply speed' })

    save()

    await waitFor(() =>
      expect(apiMocks.updateConfig).toHaveBeenCalledWith(
        expect.objectContaining({ realtime: STALE_REALTIME }),
        'rev-1',
      ),
    )
  })
})

describe('the Voice style field', () => {
  it('is absent while voice mode is off', async () => {
    renderSettings()
    await screen.findByRole('combobox', { name: 'Spoken reply speed' })
    expect(screen.queryByRole('textbox', { name: 'Voice style prompt' })).toBeNull()
  })

  it('shows the stored style and writes an edit to voice.stylePrompt, keeping the rest of the voice block', async () => {
    apiMocks.getConfig.mockResolvedValue({
      config: {
        realtime: STALE_REALTIME,
        voice: { enabled: true, mode: 'push-to-talk', stylePrompt: 'Be brief.' },
      },
      revision: 'rev-1',
    })
    renderSettings()

    const field = (await screen.findByRole('textbox', { name: 'Voice style prompt' })) as HTMLTextAreaElement
    expect(field.value).toBe('Be brief.')
    fireEvent.change(field, { target: { value: 'Much shorter, more personal, a bit funny. Make jokes.' } })

    await waitFor(() =>
      expect(apiMocks.updateConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          voice: { enabled: true, mode: 'push-to-talk', stylePrompt: 'Much shorter, more personal, a bit funny. Make jokes.' },
        }),
        'rev-1',
      ),
    )
  })
})

describe('the speaking speed (voice mode)', () => {
  beforeEach(() => apiMocks.updateConfig.mockClear())
  const speedSelect = () => screen.findByRole('combobox', { name: 'Spoken reply speed' }) as Promise<HTMLSelectElement>

  it('offers Slower, Normal, Faster and Fastest, and shows Normal when nothing is set', async () => {
    renderSettings()

    const select = await speedSelect()
    expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toEqual([
      'Slower (0.8×)',
      'Normal (1×)',
      'Faster (1.25×)',
      'Fastest (1.5×)',
    ])
    expect(select.value).toBe('1')
  })

  it('writes the chosen speed to voice.tts.speed and leaves the rest of the voice block alone', async () => {
    apiMocks.getConfig.mockResolvedValue({
      config: { realtime: STALE_REALTIME, voice: { enabled: true, tts: { voice: 'af_bella' } } },
      revision: 'rev-1',
    })
    renderSettings()

    fireEvent.change(await speedSelect(), { target: { value: '1.5' } })

    await waitFor(() =>
      expect(apiMocks.updateConfig).toHaveBeenCalledWith(
        expect.objectContaining({ voice: { enabled: true, tts: { voice: 'af_bella', speed: 1.5 } } }),
        'rev-1',
      ),
    )
  })

  it('shows a speed from the file that is not a preset as it is, and does not rewrite it by being opened', async () => {
    apiMocks.getConfig.mockResolvedValue({
      config: { realtime: STALE_REALTIME, voice: { enabled: true, tts: { speed: 1.1 } } },
      revision: 'rev-1',
    })
    renderSettings()

    const select = await speedSelect()
    expect(select.value).toBe('1.1')
    expect(Array.from(select.querySelectorAll('option')).map((o) => o.textContent)).toContain('Custom (1.1×)')
    await waitFor(() => expect(apiMocks.getConfig).toHaveBeenCalled())
    expect(apiMocks.updateConfig).not.toHaveBeenCalled()
  })

  it('says so when voice mode is off', async () => {
    renderSettings()
    await speedSelect()
    expect(screen.queryByText(/Voice mode is off/)).not.toBeNull()
  })

  it('does not say so when voice mode is on', async () => {
    apiMocks.getConfig.mockResolvedValue({
      config: { realtime: STALE_REALTIME, voice: { enabled: true } },
      revision: 'rev-1',
    })
    renderSettings()
    await speedSelect()
    expect(screen.queryByText(/Voice mode is off/)).toBeNull()
  })
})
