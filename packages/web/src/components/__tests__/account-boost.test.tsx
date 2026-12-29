import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { queryClient } from '@/lib/query-client'
import type { AccountBoostResponse, ActiveBoost, BoostAccount } from '@/lib/api-account-boost'
import { AccountBoostBanner, AccountBoostControl } from '../account-boost'

/* The boost on Settings > Engines: what the control offers an account (its headroom and reset, and the end time the boost
 * gets), what the banner says while one is on, and the one way each of them calls the gateway. */

const api = vi.hoisted(() => ({ fetchAccountBoost: vi.fn(), startAccountBoost: vi.fn(), stopAccountBoost: vi.fn() }))
vi.mock('@/lib/api-account-boost', () => api)

const HOUR = 3_600_000
const SPARE = 'claude:aaaaaaaa'
const WORK = 'claude:bbbbbbbb'

const account = (over: Partial<BoostAccount> & Pick<BoostAccount, 'account' | 'label'>): BoostAccount =>
  ({ state: 'fresh', headroomPercent: 65, window: '7d', usedPercent: 35, resetsAt: new Date(Date.now() + 5 * HOUR).toISOString(), ...over })

const accounts = [
  account({ account: 'claude', label: 'claude', headroomPercent: 80 }),
  account({ account: SPARE, label: 'spare' }),
  account({ account: WORK, label: 'work', state: 'exhausted', headroomPercent: 0 }),
]

const boosted = (over: Partial<ActiveBoost> = {}): ActiveBoost => ({
  account: SPARE, label: 'spare', startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 5 * HOUR).toISOString(), endsAtSource: 'reset', window: '7d', status: 'on', ...over,
})

function serve(response: AccountBoostResponse) {
  api.fetchAccountBoost.mockResolvedValue(response)
}

function renderBoost(...ui: React.ReactNode[]) {
  render(<QueryClientProvider client={queryClient}><>{ui}</></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  queryClient.clear()
})

describe('the control on an account card', () => {
  it('says how much room the account has and when its limiting window resets, and starts a boost until that reset', async () => {
    serve({ boost: null, accounts })
    api.startAccountBoost.mockResolvedValue({ boost: boosted(), accounts })
    renderBoost(<AccountBoostControl label="spare" />, <AccountBoostBanner />)

    expect(await screen.findByText(/65% headroom · 7d window resets in 5h/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Boost spare' }))
    expect(screen.getByRole('radio', { name: /its 7d window resets/ })).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('button', { name: 'Start boost' }))

    await waitFor(() => expect(api.startAccountBoost).toHaveBeenCalledWith(SPARE, undefined))
    expect((await screen.findByRole('status')).textContent).toMatch(/Boost on: new sessions start on spare\. Ends in 5h/)
  })

  it('starts a boost until the time the operator picks', async () => {
    serve({ boost: null, accounts })
    api.startAccountBoost.mockResolvedValue({ boost: boosted({ endsAtSource: 'custom' }), accounts })
    renderBoost(<AccountBoostControl label="claude" defaultLogin />)

    fireEvent.click(await screen.findByRole('button', { name: 'Boost claude' }))
    const at = new Date(Date.now() + 2 * HOUR)
    at.setSeconds(0, 0)
    const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    fireEvent.change(screen.getByLabelText('Boost ends at'), { target: { value: local } })
    fireEvent.click(screen.getByRole('button', { name: 'Start boost' }))

    await waitFor(() => expect(api.startAccountBoost).toHaveBeenCalledWith('claude', at.toISOString()))
  })

  it('will not start a boost that ends in the past', async () => {
    serve({ boost: null, accounts })
    renderBoost(<AccountBoostControl label="claude" defaultLogin />)
    fireEvent.click(await screen.findByRole('button', { name: 'Boost claude' }))
    fireEvent.change(screen.getByLabelText('Boost ends at'), { target: { value: '2020-01-01T10:00' } })
    expect(screen.getByRole('button', { name: 'Start boost' })).toHaveProperty('disabled', true)
  })

  it('shows the refusal the gateway gives', async () => {
    serve({ boost: null, accounts })
    api.startAccountBoost.mockRejectedValue(new Error('spare is at its limit; a boost on it would route nothing'))
    renderBoost(<AccountBoostControl label="spare" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Boost spare' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start boost' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/at its limit/)
  })

  it('cannot boost an account that is at its limit', async () => {
    serve({ boost: null, accounts })
    renderBoost(<AccountBoostControl label="work" />)
    expect(await screen.findByText('At its limit')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Boost work' })).toHaveProperty('disabled', true)
  })

  it('offers to move the boost here when another account has it', async () => {
    serve({ boost: boosted({ account: 'claude', label: 'claude' }), accounts })
    renderBoost(<AccountBoostControl label="spare" />)
    expect(await screen.findByRole('button', { name: 'Boost spare' })).toHaveProperty('textContent', 'Boost this one instead')
    expect(screen.getByText('claude is boosted now.')).toBeTruthy()
  })

  it('stops the boost from the card of the account that has it', async () => {
    serve({ boost: boosted(), accounts })
    api.stopAccountBoost.mockResolvedValue({ boost: null, accounts })
    renderBoost(<AccountBoostControl label="spare" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Stop boosting spare' }))
    await waitFor(() => expect(api.stopAccountBoost).toHaveBeenCalledTimes(1))
  })

  it('keeps the default login and a declared account that is also named claude apart', async () => {
    const namedClaude = 'claude:cccccccc'
    const both = [...accounts, account({ account: namedClaude, label: 'claude', headroomPercent: 20 })]
    serve({ boost: null, accounts: both })
    api.startAccountBoost.mockResolvedValue({ boost: boosted({ account: namedClaude, label: 'claude' }), accounts: both })
    renderBoost(<div data-testid="declared"><AccountBoostControl label="claude" /></div>)

    const card = within(await screen.findByTestId('declared'))
    expect(await card.findByText(/20% headroom/)).toBeTruthy()
    fireEvent.click(card.getByRole('button', { name: 'Boost claude' }))
    fireEvent.click(card.getByRole('button', { name: 'Start boost' }))
    await waitFor(() => expect(api.startAccountBoost).toHaveBeenCalledWith(namedClaude, undefined))
  })

  it.each([['an account it does not list', 'remote-box'], ['a gateway without the route', null]])('draws nothing for %s', async (_what, label) => {
    if (label === null) api.fetchAccountBoost.mockRejectedValue(new Error('not found'))
    else serve({ boost: null, accounts })
    renderBoost(<div data-testid="host"><AccountBoostControl label={label ?? 'spare'} /></div>)
    await waitFor(() => expect(api.fetchAccountBoost).toHaveBeenCalled())
    expect(within(screen.getByTestId('host')).queryByRole('button')).toBeNull()
  })
})

describe('the banner', () => {
  it('is not there while no boost is on', async () => {
    serve({ boost: null, accounts })
    renderBoost(<AccountBoostBanner />)
    await waitFor(() => expect(api.fetchAccountBoost).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says what is on and when it ends, and that sessions already running do not move, and stops it', async () => {
    serve({ boost: boosted(), accounts })
    api.stopAccountBoost.mockResolvedValue({ boost: null, accounts })
    renderBoost(<AccountBoostBanner />)

    const banner = await screen.findByRole('status')
    expect(banner.textContent).toMatch(/Boost on: new sessions start on spare\. Ends in 5h/)
    expect(banner.textContent).toMatch(/its 7d window resets/)
    expect(banner.textContent).toMatch(/Running sessions and sessions that name their own engine, model or profile do not move/)
    fireEvent.click(screen.getByRole('button', { name: 'Stop boost' }))
    await waitFor(() => expect(api.stopAccountBoost).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('says a boost is paused while its account is at its limit, and that it still ends on time', async () => {
    serve({ boost: boosted({ status: 'paused', pausedBecause: 'limit', endsAtSource: 'custom' }), accounts })
    renderBoost(<AccountBoostBanner />)
    const banner = await screen.findByRole('status')
    expect(banner.getAttribute('data-account-boost-banner')).toBe('paused')
    expect(banner.textContent).toMatch(/Boost paused: spare is at its limit, so new sessions route as normal until it reopens\. Ends in 5h/)
  })
})
