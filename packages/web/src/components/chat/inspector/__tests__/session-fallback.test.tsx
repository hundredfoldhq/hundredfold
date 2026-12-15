import '@/test/preload-menus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ResolvedFallbackLink, SessionFallbackChainView } from '@hundredfold/fallback-chain-wire'
import type { EnginesResponse } from '@/lib/api'
import type { SessionFallbackView } from '@/components/chat/fallback-mode-model'
import { SessionFallback } from '../session-fallback'

const apiMocks = vi.hoisted(() => ({ updateSession: vi.fn(), getEngineLimits: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: apiMocks }))

const model = (id: string, label = id) => ({ id, label, supportsEffort: false, effortLevels: [] })
const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: { name: 'claude', available: true, defaultModel: 'sonnet', effortMechanism: 'claude-flag', models: [model('sonnet', 'Sonnet 5.5')] },
    codex: { name: 'codex', available: true, defaultModel: 'gpt-5.5', effortMechanism: 'codex-config', models: [model('gpt-5.5', 'GPT-5.5')] },
    opencode: { name: 'opencode', available: true, defaultModel: 'go/x', effortMechanism: 'none', models: [model('router/vendor/long-model-v2.6-pro', 'vendor/long-model-v2.6-pro')] },
  },
}
vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return { ...actual, useModelRegistry: () => ({ data: REG, isLoading: false }) }
})

const link = (engine: string, modelId?: string, over: Partial<ResolvedFallbackLink> = {}): ResolvedFallbackLink => ({
  engine, ...(modelId ? { model: modelId } : {}), key: `${engine}|${over.profile ?? ''}|${modelId ?? ''}`, account: engine, label: [engine, modelId].filter(Boolean).join(' · '), origin: 'config', ...over,
})
const OWN = link('claude', 'sonnet')
const FIRST = link('opencode', 'go-b/mimo-v2.6-pro')
const SECOND = link('opencode', 'router/vendor/long-model-v2.6-pro')
const LAST = link('codex')

const chain = (over: Partial<SessionFallbackChainView> = {}): SessionFallbackChainView => ({
  source: 'employee', origin: { source: 'employee', id: 'reviewer' }, links: [OWN, FIRST, SECOND, LAST], position: 0, servedBy: null, next: FIRST.key, hops: [], ...over,
})
const view = (over: Partial<SessionFallbackView> = {}): SessionFallbackView => ({
  mode: 'fallback', modeSource: 'default', target: { engine: 'opencode', label: 'go-b/mimo-v2.6-pro' }, targetSource: 'config', chain: chain(), ...over,
})

const onEditChain = vi.fn()
const EMPLOYEE = { name: 'reviewer', displayName: 'Reviewer' }
function renderBlock(fallback: SessionFallbackView | null, employee: typeof EMPLOYEE | null = EMPLOYEE, undeclaredProfile = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><dl><SessionFallback sessionId="s1" view={fallback} employee={employee} undeclaredProfile={undeclaredProfile} onEditChain={onEditChain} /></dl></MemoryRouter>
    </QueryClientProvider>,
  )
}
const rows = () => within(screen.getByRole('list', { name: 'Fallback chain' })).getAllByRole('listitem')
const source = () => screen.getByTestId('inspector-chain-source').textContent

beforeEach(() => {
  onEditChain.mockReset()
  apiMocks.updateSession.mockReset().mockResolvedValue({})
  apiMocks.getEngineLimits.mockReset().mockResolvedValue({ accounts: { opencode: [{ account: 'b', label: 'Second plan', provider: 'go-b' }] } })
})

describe('the chain', () => {
  it('is one target a line by its model name, with the engine and account beneath', async () => {
    renderBlock(view())
    await waitFor(() => expect(rows()[1].textContent).toContain('Second plan'))
    expect(rows().map((row) => row.textContent)).toEqual([
      '•Sonnet 5.5In useClaude · own login',
      '1mimo-v2.6-proNextopencode · Second plan',
      '2long-model-v2.6-proopencode · router',
      '3GPT-5.5Codex',
    ])
  })

  it('marks the fallback the chat is on, and says why the targets before it are not serving', () => {
    const exhausted = { ...OWN, health: { state: 'exhausted' as const } }
    const unusable = { ...FIRST, skip: 'not-installed' as const }
    renderBlock(view({ chain: chain({ links: [exhausted, unusable, SECOND, LAST], position: 2, next: LAST.key }) }))
    const current = rows().filter((row) => row.getAttribute('aria-current'))
    expect(current.map((row) => row.textContent)).toEqual(['2long-model-v2.6-proIn useopencode · router'])
    expect(rows()[0].textContent).toContain('At its limit')
    expect(rows()[1].textContent).toContain('This engine is not installed')
    expect(rows()[3].textContent).toContain('Next')
  })

  it.each([
    ['a rejected key', 'auth', 'Its provider rejected the key'],
    ['a model the account lacks', 'model-access', 'This model is not enabled for the account'],
  ] as const)('does not call %s a limit that resets', (_what, failureClass, says) => {
    const out = { ...FIRST, health: { state: 'exhausted' as const, failureClass, until: new Date(Date.now() + 3_600_000).toISOString() } }
    renderBlock(view({ chain: chain({ links: [OWN, out, SECOND], next: SECOND.key }) }))
    expect(rows()[1].textContent).toContain(says)
    expect(rows()[1].textContent).not.toMatch(/limit|resets/)
  })

  it('is said to be out of play in auto-resume, with no next target', () => {
    renderBlock(view({ mode: 'auto-resume' }))
    expect(screen.getByText(/not used in this mode/)).toBeTruthy()
    expect(screen.queryByText('Next')).toBeNull()
  })

  it('draws nothing without a fallback view', () => {
    renderBlock(null)
    expect(screen.queryByTestId('session-fallback')).toBeNull()
  })
})

describe('the way to the editor', () => {
  it.each([
    ['the employee', { source: 'employee', id: 'reviewer' }, "From Reviewer's chain.", '/org?employee=reviewer&edit=fallback'],
    ['the account', { source: 'account', id: 'work' }, 'From the Claude · work default.', '/settings/engines?chain=claude%3Awork'],
    ['the engine', { source: 'engine', id: 'opencode' }, 'From the opencode default.', '/settings/engines?chain=opencode'],
  ] as const)('names and opens the chain of %s', (_whose, origin, says, href) => {
    renderBlock(view({ chain: chain({ source: origin.source, origin }) }))
    expect(source()).toBe(says)
    const edit = screen.getByRole('link', { name: /^Edit / })
    expect(edit.getAttribute('href')).toBe(href)
    fireEvent.click(edit)
    expect(onEditChain).toHaveBeenCalledOnce()
  })

  it('offers to set a chain up where there is none', () => {
    renderBlock(view({ target: null, chain: chain({ source: 'engine', origin: { source: 'engine', id: 'claude' }, links: [OWN], next: null }) }), null)
    expect(screen.getByTestId('inspector-no-fallback')).toBeTruthy()
    expect(source()).toBe('One set on the Claude default would apply here.')
    expect(screen.queryByRole('list', { name: 'Fallback chain' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Set up the Claude default' }).getAttribute('href')).toBe('/settings/engines?chain=claude')
  })

  it('sends a chat on an undeclared profile to its employee, whose own chain would apply', () => {
    renderBlock(view({ target: null, chain: chain({ source: 'none', origin: { source: 'none' }, links: [OWN], next: null }) }))
    expect(screen.getByRole('link', { name: "Set up Reviewer's chain" }).getAttribute('href')).toBe('/org?employee=reviewer&edit=fallback')
  })
})

describe('a chat on an undeclared profile with no employee', () => {
  const undeclared = { source: 'none' as const }

  it('is told to declare the account, and is not sent to the Claude default it never reads', () => {
    renderBlock(view({ target: null, chain: chain({ source: 'none', origin: undeclared, links: [OWN], next: null }) }), null)
    expect(source()).toContain('not a declared account')
    expect(source()).not.toContain('default')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('can still drop its own fallback model, which stands in place of nothing', () => {
    renderBlock(view({ targetSource: 'session', chain: chain({ source: 'session', origin: undeclared, links: [OWN, LAST], next: LAST.key }) }), null, true)
    expect(rows()[0].textContent).toContain('Claude · Unknown profile')
    expect(source()).toBe('Override for this chat only.')
    expect(screen.getByRole('button', { name: 'Remove override' })).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe("a chat's own fallback model", () => {
  const overridden = () => view({ targetSource: 'session', chain: chain({ source: 'session', links: [OWN, LAST], next: LAST.key }) })

  it('is labelled an override of the chain it replaces, which is still the one to edit', () => {
    renderBlock(overridden())
    expect(source()).toBe("Override for this chat only, in place of Reviewer's chain.")
    expect(screen.getByRole('link', { name: "Edit Reviewer's chain" })).toBeTruthy()
    expect(rows()).toHaveLength(2)
  })

  it('is removed from here, which brings the chain back and leaves focus on the mode button', async () => {
    apiMocks.updateSession.mockResolvedValue({ fallback: view() })
    renderBlock(overridden())
    const remove = screen.getByRole('button', { name: 'Remove override' })
    remove.focus()
    await act(async () => { fireEvent.click(remove) })
    expect(apiMocks.updateSession).toHaveBeenCalledWith('s1', { fallbackTarget: null })
    await waitFor(() => expect(source()).toBe("From Reviewer's chain."))
    expect(rows()).toHaveLength(4)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('fallback-mode-chip')))
  })

  it('shows why when the gateway refuses to remove it', async () => {
    apiMocks.updateSession.mockRejectedValue(new Error('refused'))
    renderBlock(overridden())
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove override' })) })
    expect((await screen.findByRole('alert')).textContent).toBe('refused')
    expect(source()).toContain('Override for this chat only')
  })

  it('asks about child sessions first', async () => {
    renderBlock({ ...overridden(), childSessions: 2 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove override' })) })
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    expect(apiMocks.updateSession).not.toHaveBeenCalled()
  })
})
