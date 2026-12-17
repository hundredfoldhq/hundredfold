import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarConfigWire, PlanSettings as Settings } from '@/lib/calendar-config-api'
import { PlanSettings, type PlanSettingsProps } from '../calendar/plan/plan-settings'
import type { InstanceLimits } from '../calendar/plan/run-limits'

/** No monthly limit, the way back to it, what each person has spent, and the switch for AI runs. */

const gateway = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('@/lib/auth', async (original) => ({ ...await original<object>(), authFetch: gateway.handle }))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))

const SETTINGS: Settings = {
  employee: null, engine: null, model: null, effort: null, defaultEstimateMin: 30, defaultMinChunkMin: 30,
  bufferBeforeMeetingMin: 0, bufferAfterMeetingMin: 10, bufferBetweenBlocksMin: 0, breakAfterMin: null, breakMin: null,
  freezeWindowMin: 60, horizonDays: 14, warnMarginDays: { soft: 1, hard: 2 }, stackLimit: 5, autoScheduleNewPersonalTodos: false,
  runs: { enabled: true, hourly: true }, dayLoadWarnPercent: 85, notify: { blockStart: false, leadMin: 5, dailyPlan: false },
}

let file: CalendarConfigWire
const writes: Array<{ method: string; body: Record<string, unknown> }> = []
const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  writes.length = 0
  file = {
    owner: '@operator', text: '---\nhorizonDays: 14\n---\n', version: 'v1', problems: [], issues: [], warnings: [], settings: SETTINGS,
    caps: { runsPerDay: { used: 3, limit: 30 }, monthlyUsd: { used: 42.5, limit: null } },
    spend: [
      { owner: '@operator', name: 'You', runs: 5, costUsd: 40, costUnknownRuns: 0 },
      { owner: 'user:a', name: 'Rae', runs: 3, costUsd: 2.5, runsCostUsd: 1, chatsCostUsd: 1.5, chats: 2, costUnknownRuns: 2 },
    ],
    file: 'calendar/operator.md', may: { changeSettings: true, changeLimits: true },
    allowed: { engines: ['claude'], models: ['opus'], employees: [] },
  }
  gateway.handle.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method !== 'GET') {
      writes.push({ method, body: JSON.parse(String(init?.body ?? '{}')) })
      return reply({ version: 'v2', problems: [] })
    }
    if (url.startsWith('/api/calendar/config')) return reply(file)
    if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', configPath: 'calendar/operator.md' })
    return reply({ schedules: [{ id: 'sch_a', name: 'Work hours', timeZone: null, weekly: { mon: [['09:00', '17:30']] } }] })
  })
})

const show = (props: PlanSettingsProps = {}) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanSettings {...props} /></QueryClientProvider>)

const limits = (over: Partial<InstanceLimits> = {}): InstanceLimits => ({ concurrency: 2, allowUnpricedModels: true, onChange: vi.fn(), ...over })

describe('no monthly limit', () => {
  it('says what has been spent and that nothing stops it, and is neither 0, nor a blank field, nor a full bar', async () => {
    show()
    expect(await screen.findByText('$42.50 so far, no limit')).toBeTruthy()
    // The daily limit is what is left to stop a fault that keeps starting runs, so the screen says so, with the count.
    expect(screen.getByText(/No monthly limit stops scheduler runs\. The limit on runs a day still does: 3 of 30 runs today\./)).toBeTruthy()
    expect(screen.queryByText(/of \$/)).toBeNull()
    expect(screen.queryByText(/Limit reached/)).toBeNull()
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull()
  })

  it('shows the operator "No limit" as the choice, with no number beside it, and goes to a limit and back', async () => {
    const onChange = vi.fn()
    show({ limits: limits({ monthlyUsd: null, onChange }) })
    const choice = await screen.findByRole('combobox', { name: 'Cost a month' }) as HTMLSelectElement
    expect(choice.selectedOptions[0]!.textContent).toBe('No limit')
    expect(screen.queryByRole('spinbutton', { name: 'Monthly limit' })).toBeNull()
    fireEvent.change(choice, { target: { value: 'limit' } })
    expect(onChange).toHaveBeenCalledWith({ monthlyUsd: 10 })
  })

  it('goes back to no limit from a limit, with a null that unsets it', async () => {
    const onChange = vi.fn()
    file = { ...file, caps: { ...file.caps, monthlyUsd: { used: 1, limit: 25 } } }
    show({ limits: limits({ monthlyUsd: 25, onChange }) })
    const number = await screen.findByRole('spinbutton', { name: 'Monthly limit' }) as HTMLInputElement
    expect(number.value).toBe('25')
    expect(screen.getByText('$1.00 of $25.00 (US dollars)')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox', { name: 'Cost a month' }), { target: { value: 'none' } })
    expect(onChange).toHaveBeenCalledWith({ monthlyUsd: null })
  })

  it('shows a limit of 0 as a limit that is reached, not as none', async () => {
    file = { ...file, caps: { ...file.caps, monthlyUsd: { used: 0, limit: 0 } } }
    show({ limits: limits({ monthlyUsd: 0 }) })
    expect(await screen.findByText('$0.00 of $0.00 (US dollars)')).toBeTruthy()
    expect(screen.getByText('Limit reached: no more scheduler runs until the 1st of next month.')).toBeTruthy()
    expect((await screen.findByRole('spinbutton', { name: 'Monthly limit' }) as HTMLInputElement).value).toBe('0')
  })

  it('offers the unpriced-model switch with words that fit: no limit to defeat, or one', async () => {
    file = { ...file, runsHeld: 'held' }
    const { unmount } = show({ limits: limits({ monthlyUsd: null }) })
    expect(await screen.findByText(/it is not in the month's spend/)).toBeTruthy()
    unmount()
    file = { ...file, caps: { ...file.caps, monthlyUsd: { used: 0, limit: 5 } } }
    show({ limits: limits({ monthlyUsd: 5, allowUnpricedModels: false }) })
    expect(await screen.findByText(/the monthly limit does nothing for them/)).toBeTruthy()
  })
})

describe('what each person has spent this month', () => {
  it('lists everyone for the operator, with the runs whose cost is not known beside the cost', async () => {
    show({ limits: limits({ monthlyUsd: null }) })
    const list = await screen.findByRole('list', { name: 'Spend this month' })
    const rows = within(list).getAllByRole('listitem').map((row) => row.textContent)
    expect(rows).toEqual(['You5 runs, $40.00', 'Rae3 runs, 2 chats, $2.50 · 2 runs, cost not known'])
  })

  it('shows a member their own and nobody else', async () => {
    file = { ...file, owner: 'user:a', spend: [{ owner: 'user:a', name: 'Rae', runs: 3, costUsd: 2.5, costUnknownRuns: 0 }] }
    show({ member: true })
    expect(await screen.findByText('Your spend this month')).toBeTruthy()
    const rows = within(screen.getByRole('list', { name: 'Spend this month' })).getAllByRole('listitem')
    expect(rows).toHaveLength(1)
    expect(screen.queryByText('You')).toBeNull()
  })
})

describe('AI runs', () => {
  const runs = () => screen.findByRole('switch', { name: 'AI runs' }) as Promise<HTMLInputElement>

  it('is on, and turning it off writes only that', async () => {
    show()
    const toggle = await runs()
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    await waitFor(() => expect(writes).toEqual([{ method: 'PATCH', body: { set: { runs: { enabled: false } }, expectedVersion: 'v1' } }]))
  })

  it('puts the hourly switch out of play while it is off', async () => {
    file = { ...file, settings: { ...SETTINGS, runs: { enabled: false, hourly: true } } }
    show()
    expect((await runs()).checked).toBe(false)
    const hourly = screen.getByRole('switch', { name: 'Run every hour' }) as HTMLInputElement
    expect(hourly.disabled).toBe(true)
    expect(screen.getByText('Has no effect while AI runs are off')).toBeTruthy()
  })
})

describe('the employee that runs the scheduler', () => {
  it('is a choice among those the operator allows, and None', async () => {
    file = { ...file, allowed: { engines: ['claude'], models: ['opus'], employees: ['planner', 'helper'] } }
    show()
    const choice = await screen.findByRole('combobox', { name: 'Employee' }) as HTMLSelectElement
    expect([...choice.options].map((option) => option.textContent)).toEqual(['None', 'planner', 'helper'])
    expect(screen.queryByText(/No employee is allowed/)).toBeNull()
    fireEvent.change(choice, { target: { value: 'planner' } })
    await waitFor(() => expect(writes[0]!.body).toMatchObject({ set: { employee: 'planner' } }))
  })

  it('says what to do when none is allowed, and offers none', async () => {
    show()
    const choice = await screen.findByRole('combobox', { name: 'Employee' }) as HTMLSelectElement
    expect([...choice.options].map((option) => option.textContent)).toEqual(['None'])
    expect(screen.getByText(/add their name under calendar.runs.allowed.employees in config.yaml/)).toBeTruthy()
  })
})
