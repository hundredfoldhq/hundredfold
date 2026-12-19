import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarConfigWire, PlanSettings as Settings } from '@/lib/calendar-config-api'
import { PlanSettings } from '../calendar/plan/plan-settings'
import { refusalText } from '../calendar/plan/planner-row'

/* The planner on Settings → Calendar: one button where it may be made, its name and a chat with it where there is one, each
 * refusal in plain words, and nothing where the calendar has no say. */

const gateway = vi.hoisted(() => ({ handle: vi.fn() }))
const accounts = vi.hoisted(() => ({ listOwnEmployees: vi.fn() }))
vi.mock('@/lib/auth', async (original) => ({ ...await original<object>(), authFetch: gateway.handle }))
vi.mock('@/lib/accounts-api', async (original) => ({ ...await original<object>(), accountsApi: accounts }))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [{ name: 'planner', displayName: 'Planner' }] } }) }))

const SETTINGS: Settings = {
  employee: null, engine: null, model: null, effort: null, defaultEstimateMin: 30, defaultMinChunkMin: 30,
  bufferBeforeMeetingMin: 0, bufferAfterMeetingMin: 10, bufferBetweenBlocksMin: 0, breakAfterMin: null, breakMin: null,
  freezeWindowMin: 60, horizonDays: 14, warnMarginDays: { soft: 1, hard: 2 }, stackLimit: 5, autoScheduleNewPersonalTodos: false,
  runs: { enabled: true, hourly: true }, dayLoadWarnPercent: 85, notify: { blockStart: false, leadMin: 5, dailyPlan: false },
}
const FILE: CalendarConfigWire = {
  owner: '@operator', text: '---\nhorizonDays: 14\n---\n', version: 'v1', problems: [], issues: [], warnings: [], settings: SETTINGS,
  caps: { runsPerDay: { used: 0, limit: 30 }, monthlyUsd: { used: 0, limit: null } }, spend: [],
  file: 'calendar/operator.md', may: { changeSettings: true, changeLimits: true }, allowed: { engines: ['claude'], models: [], employees: [] },
}

let planner: object
const asked: Array<{ url: string; method: string; body: unknown }> = []
const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  vi.resetAllMocks()
  asked.length = 0
  planner = { employee: null, offer: true, unavailable: null }
  accounts.listOwnEmployees.mockResolvedValue([])
  gateway.handle.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    asked.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url === '/api/calendar/planner') return reply({ made: true, employee: 'planner', planner: { employee: 'planner', offer: false, unavailable: null } }, 201)
    if (url.startsWith('/api/calendar/config')) return reply(FILE)
    if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', configPath: 'calendar/operator.md', planner })
    return reply({ schedules: [{ id: 'sch_a', name: 'Work hours', timeZone: null, weekly: {} }] })
  })
})

const show = () => render(
  <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanSettings /></QueryClientProvider></MemoryRouter>,
)

describe('the planner', () => {
  it('is one button where the calendar is on and has none, and the planner takes its place once made', async () => {
    show()
    const add = await screen.findByRole('button', { name: 'Add the planner' })
    // From the press on, the gateway has one: what it reads again says so.
    gateway.handle.mockImplementation(async (url: string, init?: RequestInit) => {
      asked.push({ url, method: init?.method ?? 'GET', body: undefined })
      if (url === '/api/calendar/planner') {
        planner = { employee: 'planner', offer: false, unavailable: null }
        return reply({ made: true, employee: 'planner' }, 201)
      }
      if (url.startsWith('/api/calendar/config')) return reply(FILE)
      if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', planner })
      return reply({ schedules: [] })
    })
    fireEvent.click(add)
    await waitFor(() => expect(asked.some((call) => call.url === '/api/calendar/planner' && call.method === 'POST')).toBe(true))
    const row = await screen.findByTestId('planner')
    expect(within(row).getByText('Planner')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add the planner' })).toBeNull()
  })

  it('names the planner, links to a chat with it, and says it follows the default model when its file names none', async () => {
    planner = { employee: 'planner', offer: false, unavailable: null }
    accounts.listOwnEmployees.mockResolvedValue([{ name: 'planner', displayName: 'Planner', department: 'mine', persona: 'p', engine: 'claude', model: null, runModel: null }])
    show()
    const row = await screen.findByTestId('planner')
    await waitFor(() => expect(within(row).getByText('Claude · Follows the default model')).toBeTruthy())
    expect(within(row).getByRole('link', { name: 'Chat with Planner' }).getAttribute('href')).toBe('/?employee=planner')
    expect(row.textContent).not.toMatch(/sonnet|opus|haiku/i)
  })

  it('says why none can be made yet, and offers no button', async () => {
    planner = { employee: null, offer: false, unavailable: 'operator_account_unset' }
    show()
    expect((await screen.findByTestId('planner-unavailable')).textContent).toMatch(/which owner account is the operator/)
    expect(screen.queryByRole('button', { name: 'Add the planner' })).toBeNull()
  })

  it("tells a board member never allowed employees that the scheduler plans without one, and where their own employees are", async () => {
    planner = { employee: null, offer: false, unavailable: 'board_member', member: { allowance: 'never', notUsed: null, choices: [] } }
    show()
    const note = await screen.findByTestId('planner-unavailable')
    expect(note.textContent).toMatch(/plans your calendar without an employee of its own/)
    expect(note.textContent).toMatch(/Once an owner allows employees of your own/)
    expect(within(note).getByRole('link', { name: 'Your employees' }).getAttribute('href')).toBe('/employees')
    expect(screen.queryByRole('button', { name: 'Add the planner' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Scheduler employee' })).toBeNull()
  })

  it('says a member whose employees are turned off plans without one, and that it comes back', async () => {
    planner = { employee: 'pat', offer: false, unavailable: 'board_member', member: { allowance: 'off', notUsed: "this person's employees are not turned on, so runs go without one", choices: [] } }
    show()
    expect((await screen.findByTestId('planner-unavailable')).textContent).toMatch(/turned off, so your scheduler plans your calendar without one.*again when an owner turns them back on/)
    expect(screen.queryByRole('combobox', { name: 'Scheduler employee' })).toBeNull()
  })

  it('lets a member whose employees are on choose one of their own, and refused ones are shown with their reason and cannot be picked', async () => {
    planner = {
      employee: null, offer: false, unavailable: 'board_member',
      member: {
        allowance: 'on', notUsed: null,
        choices: [
          { name: 'pat', displayName: 'Pat', engine: 'claude', model: 'sonnet', refusal: null },
          { name: 'sal', displayName: 'Sal', engine: 'opencode', model: 'x', refusal: 'employee sal runs on opencode, which this person\'s owners have not allowed' },
        ],
      },
    }
    show()
    const select = (await screen.findByRole('combobox', { name: 'Scheduler employee' })) as HTMLSelectElement
    const options = Array.from(select.options).map((option) => [option.textContent, option.disabled])
    expect(options).toEqual([['None: a plain scheduler', false], ['Pat (Claude · sonnet)', false], ['Sal (opencode · x)', true]])
    expect((await screen.findByTestId('planner-choice-refusals')).textContent).toMatch(/Sal cannot run your scheduler: employee sal runs on opencode/)
    fireEvent.change(select, { target: { value: 'pat' } })
    await waitFor(() => expect(asked.some((call) => call.method === 'PATCH' && call.url.startsWith('/api/calendar/config'))).toBe(true))
    expect(asked.find((call) => call.method === 'PATCH')!.body).toMatchObject({ set: { employee: 'pat' } })
  })

  it("says a member's runs use the chosen employee's engine and model while it is used, and the operator's otherwise", async () => {
    planner = { employee: 'pat', offer: false, unavailable: 'board_member', member: { allowance: 'on', notUsed: null, choices: [{ name: 'pat', displayName: 'Pat', engine: 'claude', model: 'sonnet', refusal: null }] } }
    gateway.handle.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/calendar/config')) return reply({ ...FILE, allowed: undefined, settings: { ...SETTINGS, employee: 'pat' } })
      if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', planner })
      return reply({ schedules: [] })
    })
    show()
    expect(await screen.findByText(/Runs use the engine and model of the employee you chose, and count against your monthly limit/)).toBeTruthy()
  })

  it("does not say the runs use the chosen employee while the config file has problems that hold them", async () => {
    planner = { employee: 'pat', offer: false, unavailable: 'board_member', member: { allowance: 'on', notUsed: null, choices: [{ name: 'pat', displayName: 'Pat', engine: 'claude', model: 'sonnet', refusal: 'it runs on the model sonnet, which your owners have not allowed' }] } }
    const issue = { message: 'employee pat runs on the model sonnet, which this person\'s owners have not allowed', key: 'employee', line: 2 }
    gateway.handle.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/calendar/config')) return reply({ ...FILE, allowed: undefined, problems: [issue.message], issues: [issue], settings: { ...SETTINGS, employee: 'pat' } })
      if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', planner })
      return reply({ schedules: [] })
    })
    show()
    await screen.findByRole('combobox', { name: 'Scheduler employee' })
    expect(screen.queryByText(/Runs use the engine and model of the employee you chose/)).toBeNull()
    expect(screen.getByText(/Pat cannot run your scheduler: it runs on the model sonnet/)).toBeTruthy()
  })

  it('says why the scheduler goes on without the employee the file names, and leads to Your employees where they have none', async () => {
    planner = { employee: 'pat', offer: false, unavailable: 'board_member', member: { allowance: 'on', notUsed: 'employee pat is not used: it was removed, so runs go without one', choices: [] } }
    show()
    expect((await screen.findByTestId('planner-not-used')).textContent).toMatch(/plans without the employee its file names: it was removed, so runs go without one/)
    expect(within(screen.getByTestId('planner-unavailable')).getByRole('link', { name: 'Your employees' }).getAttribute('href')).toBe('/employees')
  })

  it('draws nothing where the calendar is off or the gateway does not say', async () => {
    planner = { employee: null, offer: false, unavailable: null }
    show()
    await screen.findByText('Scheduler')
    expect(screen.queryByTestId('planner')).toBeNull()
    expect(screen.queryByTestId('planner-unavailable')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add the planner' })).toBeNull()
  })

  it('says each refusal in plain words, with the problems it lists', async () => {
    gateway.handle.mockImplementation(async (url: string) => {
      if (url === '/api/calendar/planner') return reply({ error: 'raw', code: 'planner_would_hold_runs', problems: ['engine "x" is not allowed'] }, 409)
      if (url.startsWith('/api/calendar/config')) return reply(FILE)
      if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', planner })
      return reply({ schedules: [] })
    })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Add the planner' }))
    const refused = await screen.findByTestId('planner-refused')
    expect(refused.textContent).toContain("A planner would hold this calendar's runs back, so none was made.")
    expect(within(refused).getByText('engine "x" is not allowed')).toBeTruthy()
    expect(refused.textContent).not.toContain('raw')
  })

  it('says where to change the engines when none a run can be held to is allowed', () => {
    const text = refusalText({ made: false, code: 'planner_no_engine', error: 'raw', problems: [] })
    expect(text).toMatch(/calendar\.runs\.allowed\.engines in config\.yaml/)
  })

  it('knows every refusal the gateway gives, and falls back to its words for one it does not', () => {
    for (const code of ['operator_account_unset', 'planner_not_for_members', 'planner_not_needed', 'calendar_config_uneditable', 'planner_no_engine', 'planner_would_hold_runs', 'planner_failed', 'calendar_off']) {
      expect(refusalText({ made: false, code, error: 'raw', problems: [] }), code).not.toBe('raw')
    }
    expect(refusalText({ made: false, code: 'other', error: 'raw', problems: [] })).toBe('raw')
  })
})
