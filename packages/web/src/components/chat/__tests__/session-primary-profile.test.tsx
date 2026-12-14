import "@/test/preload-menus"
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { useState, type ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { EnginesResponse } from '@/lib/api'

const engines = () => within(screen.getByRole('group', { name: 'Engines' }))

function renderRow(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeAll(() => {
  const g = globalThis as unknown as { ResizeObserver?: unknown }
  if (!g.ResizeObserver) {
    g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
  const proto = Element.prototype as unknown as Record<string, unknown>
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {}
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {}
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {}
})

const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: {
      name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'claude-flag',
      models: [{ id: 'opus', label: 'Opus 4.8', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] }],
    },
    opencode: {
      name: 'opencode', available: true, defaultModel: 'opencode-go/x', effortMechanism: 'none',
      models: [{ id: 'opencode-go/x', label: 'X', supportsEffort: false, effortLevels: [] }],
    },
  },
}

const onlyClaude = { current: false }
vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return {
    ...actual,
    useModelRegistry: () => ({
      data: onlyClaude.current ? { ...REG, engines: { claude: REG.engines.claude } } : REG,
      isLoading: false,
    }),
  }
})

// `null` = the chains read has not loaded (or failed): data is undefined.
const profilesHolder: { current: string[] | null } = { current: ['work'] }
// Accounts declared on another host: the chains read lists them too, for a remote employee's fallback.
const remoteProfilesHolder: { current: string[] } = { current: [] }
vi.mock('@/hooks/use-fallback-chains', () => ({
  useFallbackChains: () => ({
    data: profilesHolder.current
      ? {
          profiles: [
            ...profilesHolder.current.map((name) => ({ name, account: name, configDir: `/x/${name}` })),
            ...remoteProfilesHolder.current.map((name) => ({ name, account: `claude@ci@box:${name}`, configDir: `/x/${name}`, remote: { host: 'box', destination: 'ci@box' } })),
          ],
          subjects: [],
        }
      : undefined,
  }),
}))

const previewCalls: unknown[] = []
vi.mock('@/lib/api', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getFallbackPreview: (selection: unknown) => {
        previewCalls.push(selection)
        return Promise.resolve({ fallback: null })
      },
    },
  }
})

import { ModelSelectorRow, type SelectorValue } from '../model-selector-row'
import { useNewChatFallback } from '../use-new-chat-fallback'
import { renderHook } from '@testing-library/react'
import { toFreshChatSource } from '../use-stale-chat-notice'
import { buildFreshChatParams, buildNewSessionParams, composeSessionEngine, continuationProfile, effectivePrimaryProfile, sessionChoseOwnLogin, resolveNewSessionSelector, startableProfileNames } from '../new-chat-helpers'
import { readNewSessionSelector, writeNewSessionSelector } from '../new-session-selector'

function Harness({ initial, onChange }: { initial: SelectorValue; onChange?: (v: SelectorValue) => void }) {
  const [val, setVal] = useState<SelectorValue>(initial)
  return (
    <ModelSelectorRow
      mode="new"
      allowProfiles
      value={val}
      onChange={(v) => { setVal(v); onChange?.(v) }}
    />
  )
}

function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: /model and effort/i }))
}

describe('primary profile wire composition', () => {
  it('starts only on local accounts: a remote-declared one is not a primary the gateway takes', () => {
    const chains = {
      profiles: [
        { name: 'work', account: 'claude:1', configDir: '/x/work' },
        { name: 'box', account: 'claude@ci@box:2', configDir: '/x/box', remote: { host: 'box', destination: 'ci@box' } },
      ],
    }
    expect(startableProfileNames(chains)).toEqual(['work'])
    expect(effectivePrimaryProfile({ profile: 'box', declared: startableProfileNames(chains) })).toBeUndefined()
    expect(startableProfileNames(undefined)).toBeUndefined()
  })

  it('composes claude:<name> for create, and only for claude', () => {
    expect(composeSessionEngine('claude', 'work')).toBe('claude:work')
    expect(composeSessionEngine('claude', undefined)).toBe('claude')
    expect(composeSessionEngine('opencode', 'work')).toBe('opencode')
    const params = buildNewSessionParams({ message: 'hi', selectedEmployee: null, engine: 'claude', profile: 'work' })
    expect(params.engine).toBe('claude:work')
    const bare = buildNewSessionParams({ message: 'hi', selectedEmployee: null, engine: 'claude' })
    expect(bare.engine).toBe('claude')
  })

  it('keeps the profile beside the bare engine in the remembered selection', () => {
    const resolved = resolveNewSessionSelector({
      storedSelector: { engine: 'claude', model: 'opus', profile: 'work' },
      manuallyChanged: false,
    })
    expect(resolved).toEqual({ engine: 'claude', model: 'opus', profile: 'work' })
    const offClaude = resolveNewSessionSelector({
      storedSelector: { engine: 'opencode', model: 'x', profile: 'work' },
      manuallyChanged: false,
    })
    expect(offClaude.profile).toBeUndefined()

    writeNewSessionSelector({ engine: 'claude', model: 'opus', profile: 'work' })
    expect(readNewSessionSelector()).toEqual({ engine: 'claude', model: 'opus', profile: 'work' })
  })
})

describe('fallback preview for a chosen profile', () => {
  it('previews the chain of the composed claude:<name> engine', async () => {
    previewCalls.length = 0
    renderHook(() => useNewChatFallback({ active: true, engine: composeSessionEngine('claude', 'work'), model: 'opus' }))
    await waitFor(() => expect(previewCalls.length).toBeGreaterThan(0))
    expect(previewCalls[0]).toEqual(expect.objectContaining({ engine: 'claude:work', model: 'opus' }))
  })
})

describe('ModelSelectorRow primary profile picker', () => {
  beforeEach(() => { profilesHolder.current = ['work']; remoteProfilesHolder.current = []; onlyClaude.current = false })

  it('offers only accounts on this machine, never one declared on another host', async () => {
    remoteProfilesHolder.current = ['box']
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', profile: 'box' }} onChange={onChange} />)
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).not.toContain('box')
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /claude · work/i })).toBeTruthy()
    expect(engines().queryByRole('button', { name: /claude · box/i })).toBeNull()
  })

  it('lists Claude once per declared profile and picking one records it beside the engine', async () => {
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /^claude · own login$/i })).toBeTruthy()
    fireEvent.click(engines().getByRole('button', { name: /claude · work/i }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude', model: 'opus', profile: 'work' }))
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).toContain('Claude · work · Opus 4.8')
  })

  it('with no declared accounts the engine panel is exactly as before', async () => {
    profilesHolder.current = []
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus' }} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /^claude$/i })).toBeTruthy()
    expect(engines().queryByRole('button', { name: /claude ·/i })).toBeNull()
  })

  it('switching to another engine drops the profile', async () => {
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', profile: 'work' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /^opencode$/i }))
    const last = onChange.mock.calls.at(-1)?.[0] as SelectorValue
    expect(last.engine).toBe('opencode')
    expect(last.profile).toBeUndefined()
  })

  it('does not offer or show a remembered profile that is no longer declared, and never rewrites the choice', async () => {
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', profile: 'gone' }} onChange={onChange} />)
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).not.toContain('gone')
    // The correction is derived: nothing is reported as a user edit, so employee defaults keep applying and storage is untouched.
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows no remembered profile until the chains read has confirmed it', () => {
    profilesHolder.current = null
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', profile: 'work' }} />)
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).not.toContain('work')
  })

  it('shows no remembered profile for a remote employee, and leaves the choice alone', () => {
    const onChange = vi.fn()
    renderRow(
      <ModelSelectorRow mode="new" allowProfiles employeeRemote value={{ engine: 'claude', model: 'opus', profile: 'work' }} onChange={onChange} />,
    )
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).not.toContain('work')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows the profile for an existing session only while it is on claude', () => {
    renderRow(
      <ModelSelectorRow mode="existing" value={{ engine: 'opencode', model: 'opencode-go/x', profile: 'work' }} onChange={() => {}} />,
    )
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).not.toContain('work')
  })

  it('keeps a long profile name in the collapsed label, which truncates rather than growing the chip', () => {
    const long = 'a-very-long-declared-account-name-for-the-work-login'
    profilesHolder.current = [long]
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', profile: long }} />)
    const trigger = screen.getByRole('button', { name: /model and effort/i })
    expect(trigger.getAttribute('aria-label')).toContain(`Claude · ${long} · Opus 4.8`)
    expect(trigger.className).toContain('max-w-full')
    expect(trigger.querySelector('.truncate')).toBeTruthy()
  })

  it('hides the profile rows for a remote employee', async () => {
    renderRow(
      <ModelSelectorRow mode="new" allowProfiles employeeRemote value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />,
    )
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /^claude$/i })).toBeTruthy()
    expect(engines().queryByRole('button', { name: /claude ·/i })).toBeNull()
  })

  it('shows an existing session profile in the collapsed label, even one no longer declared', () => {
    profilesHolder.current = []
    renderRow(
      <ModelSelectorRow mode="existing" allowProfiles value={{ engine: 'claude', model: 'opus', profile: 'work' }} onChange={() => {}} />,
    )
    expect(screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')).toContain('Claude · work · Opus 4.8')
  })

  it('offers the profile rows in an existing chat, with the session\'s own one checked', async () => {
    const onChange = vi.fn()
    renderRow(<ModelSelectorRow mode="existing" allowProfiles value={{ engine: 'claude', model: 'opus', profile: 'work' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    const own = await engines().findByRole('button', { name: /^claude · own login$/i })
    const work = engines().getByRole('button', { name: /claude · work/i })
    expect(own.querySelector('svg')).toBeNull()
    expect(work.querySelector('svg')).not.toBeNull()
    fireEvent.click(own)
    const last = onChange.mock.calls.at(-1)?.[0] as SelectorValue
    expect(last.engine).toBe('claude')
    expect(last.profile).toBeUndefined()
  })

  it('still reaches the profile rows when Claude is the only installed engine, and not without profiles', async () => {
    onlyClaude.current = true
    const first = renderRow(<ModelSelectorRow mode="existing" allowProfiles value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /claude · work/i })).toBeTruthy()
    first.unmount()
    profilesHolder.current = []
    renderRow(<ModelSelectorRow mode="existing" allowProfiles value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />)
    openMenu()
    expect(await screen.findByText(/refresh models/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /switch engine/i })).toBeNull()
  })

  it('checks no row for a session profile that is no longer declared, rather than own login', async () => {
    renderRow(<ModelSelectorRow mode="existing" allowProfiles value={{ engine: 'claude', model: 'opus', profile: 'gone' }} onChange={() => {}} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    const own = await engines().findByRole('button', { name: /^claude · own login$/i })
    expect(own.querySelector('svg')).toBeNull()
  })

  it('picking a profile in an existing chat from own login records it beside claude', async () => {
    const onChange = vi.fn()
    renderRow(<ModelSelectorRow mode="existing" allowProfiles value={{ engine: 'claude', model: 'opus' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /claude · work/i }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude', profile: 'work' }))
  })

  it('hides the profile rows in an existing chat whose employee is remote', async () => {
    renderRow(<ModelSelectorRow mode="existing" allowProfiles employeeRemote value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    expect(await engines().findByRole('button', { name: /^claude$/i })).toBeTruthy()
    expect(engines().queryByRole('button', { name: /claude ·/i })).toBeNull()
  })
})

describe('effectivePrimaryProfile', () => {
  it('only passes a profile confirmed declared for a local employee', () => {
    expect(effectivePrimaryProfile({ profile: 'work', declared: ['work'] })).toBe('work')
    expect(effectivePrimaryProfile({ profile: 'work', declared: undefined })).toBeUndefined()
    expect(effectivePrimaryProfile({ profile: 'work', declared: [] })).toBeUndefined()
    expect(effectivePrimaryProfile({ profile: 'gone', declared: ['work'] })).toBeUndefined()
    expect(effectivePrimaryProfile({ profile: 'work', declared: ['work'], employeeRemote: true })).toBeUndefined()
    expect(effectivePrimaryProfile({ declared: ['work'] })).toBeUndefined()
  })

  it('passes the own-login choice only beside a balanced split, for a local employee', () => {
    expect(effectivePrimaryProfile({ profile: '@own', declared: ['work'], balanced: true })).toBe('@own')
    expect(effectivePrimaryProfile({ profile: '@own', declared: undefined, balanced: true })).toBe('@own')
    expect(effectivePrimaryProfile({ profile: '@own', declared: ['work'] })).toBeUndefined()
    expect(effectivePrimaryProfile({ profile: '@own', declared: ['work'], balanced: true, employeeRemote: true })).toBeUndefined()
    expect(composeSessionEngine('claude', '@own')).toBe('claude:@own')
    expect(composeSessionEngine('opencode', '@own')).toBe('opencode')
    expect(buildNewSessionParams({ message: 'hi', selectedEmployee: null, engine: 'claude', profile: '@own' }).engine).toBe('claude:@own')
  })
})

describe('a fresh continuation chat', () => {
  const previous = { employee: 'lead', engine: 'claude', model: 'opus', effortLevel: 'high', profile: 'work' }

  it('continues on the previous session\'s Claude account', () => {
    expect(buildFreshChatParams({ message: 'go', previous })).toMatchObject({ employee: 'lead', engine: 'claude:work', model: 'opus', effortLevel: 'high' })
  })

  it('does not send the profile for a remote employee, or when there was none', () => {
    expect(buildFreshChatParams({ message: 'go', previous, employeeRemote: true }).engine).toBe('claude')
    expect(buildFreshChatParams({ message: 'go', previous: { ...previous, profile: undefined } }).engine).toBe('claude')
  })
})

const OWN = '@own'

describe('a continuation of a session started on Main login', () => {
  const PICK = { at: 't', trigger: 'start', source: 'engine', groupIndex: 0, picked: 'claude', reason: 'weighted', candidates: [{ account: 'claude', label: 'own', state: 'fresh', weight: 60, sharePercent: 60 }] }
  const chains = (withGroup: boolean) => ({
    profiles: [{ name: 'work', account: 'claude:work', configDir: '/x/work' }],
    subjects: [{ kind: 'employee', id: 'lead', primary: null, configured: null, legacy: false, effective: [], ...(withGroup ? { startPick: PICK } : {}) }],
  }) as never
  const record = (over: Record<string, unknown>) => ({ id: 's1', employee: 'lead', engine: 'claude', model: 'opus', claudeProfile: null, transportMeta: {}, ...over })
  const continuedEngine = (session: Record<string, unknown>, withGroup = true) => {
    const previous = toFreshChatSource('s1', session)
    return buildFreshChatParams({ message: 'go', previous: { ...previous, profile: continuationProfile(previous, chains(withGroup)) } }).engine
  }

  it('reads the recorded choice and nothing else: a missing pick says nothing', () => {
    expect(sessionChoseOwnLogin(record({ transportMeta: { ownLogin: true } }))).toBe(true)
    // No pick and no marker: a session from before balancing, or one with no group to balance across. Not a choice.
    expect(sessionChoseOwnLogin(record({}))).toBe(false)
    expect(sessionChoseOwnLogin(record({ transportMeta: null }))).toBe(false)
    expect(sessionChoseOwnLogin(record({ transportMeta: { accountPick: PICK } }))).toBe(false)
    expect(sessionChoseOwnLogin(record({ transportMeta: { ownLogin: 'yes' } }))).toBe(false)
    expect(sessionChoseOwnLogin(record({ engine: 'codex', transportMeta: { ownLogin: true } }))).toBe(false)
    expect(sessionChoseOwnLogin(null)).toBe(false)
  })

  it('continues as claude:@own when the record carries the marker and the chain has a home group', () => {
    expect(continuedEngine(record({ transportMeta: { ownLogin: true } }))).toBe('claude:@own')
  })

  it('continues bare, balanced again, with no pick and no marker (a session older than balancing, or a plain one)', () => {
    expect(continuedEngine(record({}))).toBe('claude')
    expect(continuedEngine(record({ transportMeta: null }))).toBe('claude')
  })

  it('continues bare when the session was balanced (it has a pick)', () => {
    expect(continuedEngine(record({ transportMeta: { accountPick: PICK } }))).toBe('claude')
  })

  it('continues bare when the chain has no home group, where the bare engine already is the own login', () => {
    expect(continuedEngine(record({ transportMeta: { ownLogin: true } }), false)).toBe('claude')
  })

  it('still continues on a declared account, and drops it once it is no longer declared', () => {
    expect(continuedEngine(record({ claudeProfile: { name: 'work', key: 'claude:work' } }))).toBe('claude:work')
    expect(continuedEngine(record({ claudeProfile: { name: 'gone', key: 'claude:gone' } }))).toBe('claude')
  })

  it('is not sent for a remote employee: the picker hides the row there', () => {
    const previous = toFreshChatSource('s1', record({ transportMeta: { ownLogin: true } }))
    expect(buildFreshChatParams({ message: 'go', previous: { ...previous, profile: OWN }, employeeRemote: true }).engine).toBe('claude')
  })
})
