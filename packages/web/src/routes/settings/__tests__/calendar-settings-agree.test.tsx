import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CALENDAR_SETTINGS } from '@hundredfold/calendar-settings'
import type { CalendarConfigWire, PlanSettings as Settings } from '@/lib/calendar-config-api'
import { PlanSettings } from '../calendar/plan/plan-settings'

/**
 * The screen's half of "the file, the screen and the tool agree on every setting": each setting in the one list
 * (packages/hundredfold/src/shared/calendar-settings.ts) has a control on Settings → Calendar, under the name the list gives it.
 * The gateway's half, for the file, the skill and the tool, is calendar/__tests__/settings-agree.test.ts there.
 */

const gateway = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('@/lib/auth', async (original) => ({ ...await original<object>(), authFetch: gateway.handle }))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))

/** Every conditional control on: breaks, and a notice before work starts. */
const SETTINGS: Settings = {
  employee: null, engine: null, model: null, effort: null, defaultEstimateMin: 30, defaultMinChunkMin: 30,
  bufferBeforeMeetingMin: 0, bufferAfterMeetingMin: 10, bufferBetweenBlocksMin: 0, breakAfterMin: 90, breakMin: 10,
  freezeWindowMin: 60, horizonDays: 14, warnMarginDays: { soft: 1, hard: 2 }, stackLimit: 5, autoScheduleNewPersonalTodos: false,
  runs: { enabled: true, hourly: true }, dayLoadWarnPercent: 85, notify: { blockStart: true, leadMin: 5, dailyPlan: false },
}

const reply = (body: object) => new Response(JSON.stringify(body), { status: 200 })

beforeEach(() => {
  const file: CalendarConfigWire = {
    owner: '@operator', text: '---\n---\n', version: 'v1', problems: [], issues: [], warnings: [], settings: SETTINGS,
    caps: { runsPerDay: { used: 0, limit: 30 }, monthlyUsd: { used: 0, limit: null } }, spend: [],
    file: 'calendar/operator.md', may: { changeSettings: true, changeLimits: true },
    allowed: { engines: ['claude'], models: ['opus'], employees: ['planner'] },
    // A held run is what makes the unpriced-model switch show.
    runsHeld: null,
  }
  gateway.handle.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/calendar/config')) return reply(file)
    if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', configPath: 'calendar/operator.md' })
    return reply({ schedules: [{ id: 'sch_a', name: 'Work hours', timeZone: null, weekly: { mon: [['09:00', '17:30']] } }] })
  })
})

describe('Settings → Calendar', () => {
  it('has a control for every setting the calendar has, named as the list names it', async () => {
    const limits = { runsPerDay: 30, monthlyUsd: null, concurrency: 2, allowUnpricedModels: true, onChange: vi.fn() }
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanSettings limits={limits} /></QueryClientProvider>)
    await screen.findByRole('switch', { name: 'AI runs' })
    const missing = CALENDAR_SETTINGS.filter(({ label }) => screen.queryAllByLabelText(label).length === 0).map(({ key }) => key)
    expect(missing).toEqual([])
  })
})
