import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarConfigWire, PlanSettings as Settings } from '@/lib/calendar-config-api'
import { PlanSettings, type PlanSettingsProps } from '../calendar/plan/plan-settings'

/** A gateway holding one config file, as the routes answer it. */
const gateway = vi.hoisted(() => ({ handle: vi.fn() }))
vi.mock('@/lib/auth', async (original) => ({ ...await original<object>(), authFetch: gateway.handle }))
vi.mock('@/hooks/use-model-registry', () => ({ useModelRegistry: () => ({ data: undefined }) }))

const SETTINGS: Settings = {
  employee: null, engine: null, model: null, effort: null, defaultEstimateMin: 30, defaultMinChunkMin: 30,
  bufferBeforeMeetingMin: 0, bufferAfterMeetingMin: 10, bufferBetweenBlocksMin: 0, breakAfterMin: null, breakMin: null,
  freezeWindowMin: 60, horizonDays: 14, warnMarginDays: { soft: 1, hard: 2 }, stackLimit: 5, autoScheduleNewPersonalTodos: false,
  runs: { enabled: true, hourly: true }, dayLoadWarnPercent: 85, notify: { blockStart: false, leadMin: 5, dailyPlan: false },
}
const TEXT = '---\nfreezeWindowMin: 60\nhorizonDays: 14\n---\n- Rules\n'

let file: CalendarConfigWire
/** Holds writes on the wire until it is let go, and what the gateway does with one that it takes. */
let wire: Promise<void> | null
let take: ((body: Record<string, unknown>) => void) | null
/** The next write's refusal, if it is to be refused. */
let refuse: { status: number; body: object; also?: () => void } | null
const writes: { method: string; url: string; body: Record<string, unknown> }[] = []

const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status })

function answer(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET'
  if (method !== 'GET') {
    writes.push({ method, url, body: JSON.parse(String(init?.body ?? '{}')) })
    if (refuse) {
      const { status, body, also } = refuse
      refuse = null
      also?.()
      return reply(body, status)
    }
    take?.(JSON.parse(String(init?.body ?? '{}')))
    return reply({ version: file.version, problems: [] })
  }
  if (url.startsWith('/api/calendar/config')) return reply(file)
  if (url.startsWith('/api/calendar/settings')) return reply({ owner: '@operator', enabled: true, timeZone: 'Europe/London', defaultScheduleId: 'sch_a', configPath: 'calendar/operator.md' })
  return reply({ schedules: [{ id: 'sch_a', name: 'Work hours', timeZone: null, weekly: { mon: [['09:00', '17:30']] } }, { id: 'sch_b', name: 'Any time', timeZone: null, weekly: {} }] })
}

/** Writes wait until the returned function is called. */
function holdWrites(): () => void {
  let letGo = () => {}
  wire = new Promise((resolve) => { letGo = resolve })
  return () => {
    wire = null
    letGo()
  }
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function show(props: PlanSettingsProps = {}, client = newClient()) {
  return render(<QueryClientProvider client={client}><PlanSettings {...props} /></QueryClientProvider>)
}

const control = (name: string) => screen.findByRole('combobox', { name }) as Promise<HTMLSelectElement>
const choose = async (name: string, value: string) => fireEvent.change(await control(name), { target: { value } })
const editor = () => screen.findByRole('textbox', { name: 'Config file' }) as Promise<HTMLTextAreaElement>
/** Presses a button of the notice, once the file has been read again. */
async function answerNotice(name: string) {
  const button = await screen.findByRole('button', { name }) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
}
const sent = (method: string) => writes.filter((write) => write.method === method).map((write) => write.body)
const newer = (text: string) => { file = { ...file, text, version: 'v2' } }

beforeEach(() => {
  writes.length = 0
  refuse = null
  wire = null
  take = null
  file = {
    owner: '@operator', text: TEXT, version: 'v1', problems: [], issues: [], warnings: [], settings: SETTINGS,
    caps: { runsPerDay: { used: 3, limit: 30 }, monthlyUsd: { used: 1.5, limit: 10 } },
    spend: [{ owner: '@operator', name: 'You', runs: 3, costUsd: 1.5, costUnknownRuns: 0 }],
    file: 'calendar/operator.md', may: { changeSettings: true, changeLimits: true },
    allowed: { engines: ['claude'], models: ['opus'], employees: [] },
  }
  gateway.handle.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method && wire) await wire
    return answer(url, init)
  })
})

describe('the planning form', () => {
  it('writes one setting at the version it read, and shows the file beside it', async () => {
    show()
    await choose('Freeze window', '120')
    await waitFor(() => expect(sent('PATCH')).toEqual([{ set: { freezeWindowMin: 120 }, expectedVersion: 'v1' }]))
    expect((await editor()).value).toBe(TEXT)
  })

  it('turns breaks on with a length and off with a null', async () => {
    const { unmount } = show()
    await choose('Break after', '90')
    await waitFor(() => expect(sent('PATCH')[0]).toMatchObject({ set: { breakAfterMin: 90, breakMin: 10 } }))
    unmount()
    file = { ...file, settings: { ...SETTINGS, breakAfterMin: 90, breakMin: 15 } }
    show()
    await choose('Break after', '0')
    await waitFor(() => expect(sent('PATCH')[1]).toMatchObject({ set: { breakAfterMin: null } }))
  })

  it('has notifications off, and turns each on by itself', async () => {
    show()
    const starts = await screen.findByRole('switch', { name: 'Before work starts' }) as HTMLInputElement
    expect([starts.checked, (screen.getByRole('switch', { name: 'Today\'s plan' }) as HTMLInputElement).checked]).toEqual([false, false])
    fireEvent.click(starts)
    await waitFor(() => expect(sent('PATCH')).toMatchObject([{ set: { notify: { blockStart: true } } }]))
  })

  it('says a newer file was not written over, shows what changed, and saves again only when asked', async () => {
    refuse = { status: 409, body: { error: 'changed', code: 'version_conflict' }, also: () => newer(TEXT.replace('14', '21')) }
    show()
    await choose('Freeze window', '120')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('changed somewhere else, so this was not saved:')
    expect(within(alert).getByRole('list', { name: 'Not saved' }).textContent).toBe('freezeWindowMin: 120')
    const changed = await within(alert).findByLabelText('What changed in the file')
    await waitFor(() => expect(changed.textContent).toContain('added: horizonDays: 21'))
    expect(changed.textContent).toContain('removed: horizonDays: 14')
    expect(sent('PATCH')).toHaveLength(1)

    await answerNotice('Save my change too')
    await waitFor(() => expect(sent('PATCH')[1]).toEqual({ set: { freezeWindowMin: 120 }, expectedVersion: 'v2' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('writes changes made in a row each on the version the last one left, not on one read since', async () => {
    let version = 1
    // Someone else's edit lands right after each write, so what is read back is never what was written.
    take = () => {
      version += 1
      file = { ...file, version: `v${version}` }
      queueMicrotask(() => { file = { ...file, version: 'theirs' } })
    }
    show()
    const letGo = holdWrites()
    await choose('Freeze window', '120')
    await choose('Plan ahead', '28')
    expect([(await control('Freeze window')).value, (await control('Plan ahead')).value]).toEqual(['120', '28'])
    letGo()
    await waitFor(() => expect(sent('PATCH')).toEqual([
      { set: { freezeWindowMin: 120 }, expectedVersion: 'v1' },
      { set: { horizonDays: 28 }, expectedVersion: 'v2' },
    ]))
  })

  it('does not send a change queued behind a refused one over a newer file, and keeps both', async () => {
    refuse = { status: 409, body: { error: 'changed', code: 'version_conflict' }, also: () => newer(TEXT.replace('14', '21')) }
    show()
    const letGo = holdWrites()
    await choose('Freeze window', '120')
    await choose('Plan ahead', '28')
    letGo()
    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(within(alert).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['freezeWindowMin: 120', 'horizonDays: 28']))
    await waitFor(() => expect(alert.textContent).toContain('added: horizonDays: 21'))
    expect(sent('PATCH')).toHaveLength(1)
    await answerNotice('Save my change too')
    await waitFor(() => expect(sent('PATCH')[1]).toEqual({ set: { freezeWindowMin: 120, horizonDays: 28 }, expectedVersion: 'v2' }))
  })

  it('takes no other change until an unsaved one is answered, and then goes on', async () => {
    refuse = { status: 409, body: { error: 'changed', code: 'version_conflict' }, also: () => newer(TEXT.replace('14', '21')) }
    show()
    await choose('Freeze window', '120')
    await screen.findByRole('alert')
    expect((await control('Plan ahead')).matches(':disabled')).toBe(true)
    await answerNotice('Leave it')
    expect(screen.queryByRole('alert')).toBeNull()
    expect((await control('Plan ahead')).matches(':disabled')).toBe(false)
    expect(sent('PATCH')).toHaveLength(1)
  })

  it('keeps a change that failed for another reason, with the ones queued behind it, and tries them again together', async () => {
    refuse = { status: 500, body: { error: 'The disk is full' } }
    show()
    const letGo = holdWrites()
    await choose('Freeze window', '120')
    fireEvent.click(await screen.findByRole('switch', { name: 'Before work starts' }))
    fireEvent.click(await screen.findByRole('switch', { name: 'Today\'s plan' }))
    letGo()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('This was not saved (The disk is full):')
    await waitFor(() => expect(within(alert).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['freezeWindowMin: 120', 'notify.blockStart: true', 'notify.dailyPlan: true']))
    expect(screen.queryByText('Saved')).toBeNull()
    expect(sent('PATCH')).toHaveLength(1)
    await answerNotice('Try again')
    await waitFor(() => expect(sent('PATCH')[1]).toEqual({ set: { freezeWindowMin: 120, notify: { blockStart: true, dailyPlan: true } }, expectedVersion: 'v1' }))
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('cannot be used while the file has problems, and says the calendar still works', async () => {
    file = { ...file, text: '---\nhorizonDays: 900\n---\n', problems: ['bad'], issues: [{ message: 'horizonDays must be a whole number from 1 to 60', key: 'horizonDays', line: 2 }] }
    show()
    expect((await control('Freeze window')).matches(':disabled')).toBe(true)
    expect(screen.getByText(/scheduler runs are on hold and the settings below can't be changed here\. Your calendar still works/)).toBeTruthy()
    const line = screen.getByRole('button', { name: /Line 2/ })
    expect(line.textContent).toContain('horizonDays: 900')
    expect(line.parentElement!.textContent).toContain('must be a whole number from 1 to 60')
    fireEvent.click(line)
    const text = await editor()
    expect(text.value.slice(text.selectionStart, text.selectionEnd)).toBe('horizonDays: 900')
  })
})

describe('the file editor', () => {
  const type = async (text: string) => fireEvent.change(await editor(), { target: { value: text } })
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

  it('holds the form while it has unsaved text, and saves the whole file', async () => {
    show()
    await type('---\nhorizonDays: 7\n---\n')
    expect((await control('Freeze window')).matches(':disabled')).toBe(true)
    press('Save file')
    await waitFor(() => expect(sent('PUT')).toEqual([{ text: '---\nhorizonDays: 7\n---\n', expectedVersion: 'v1' }]))
  })

  it('keeps what is typed while a save is on its way, as a draft of the file just saved', async () => {
    take = ({ text }) => { file = { ...file, text: String(text), version: 'v2' } }
    show()
    const letGo = holdWrites()
    await type('- one')
    press('Save file')
    await type('- one\n- two')
    letGo()
    await waitFor(() => expect(sent('PUT')).toEqual([{ text: '- one', expectedVersion: 'v1' }]))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save file' }) as HTMLButtonElement).disabled).toBe(false))
    expect((await editor()).value).toBe('- one\n- two')
    expect(screen.getByText('Not saved yet')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    press('Save file')
    await waitFor(() => expect(sent('PUT')[1]).toEqual({ text: '- one\n- two', expectedVersion: 'v2' }))
  })

  it('still has unsaved text after a visit to another section', async () => {
    const client = newClient()
    const { unmount } = show({}, client)
    await type('- mine')
    unmount()
    show({}, client)
    expect((await editor()).value).toBe('- mine')
    expect(screen.getByText('Not saved yet')).toBeTruthy()
  })

  it('keeps refused text and names the line of each problem', async () => {
    refuse = { status: 422, body: { error: 'no', code: 'calendar_config_invalid', issues: [{ message: 'unknown setting: colour', key: 'colour', line: 2 }] } }
    show()
    await type('---\ncolour: red\n---\n')
    press('Save file')
    expect((await screen.findByRole('button', { name: /Line 2/ })).textContent).toContain('colour: red')
    expect(screen.getByText(/Not saved: these would put scheduler runs on hold/)).toBeTruthy()
    expect((await editor()).value).toBe('---\ncolour: red\n---\n')
  })

  it('never writes over a newer file unasked', async () => {
    refuse = { status: 409, body: { error: 'changed', code: 'version_conflict' }, also: () => newer(TEXT.replace('14', '21')) }
    show()
    await type('mine')
    press('Save file')
    const alert = await screen.findByText(/changed somewhere else while you were editing/)
    expect(alert.parentElement!.textContent).toContain('added: horizonDays: 21')
    expect((await editor()).value).toBe('mine')
    expect((screen.getByRole('button', { name: 'Save file' }) as HTMLButtonElement).disabled).toBe(true)
    press('Replace it with mine')
    await waitFor(() => expect(sent('PUT')[1]).toEqual({ text: 'mine', expectedVersion: 'v2' }))
  })
})

describe('limits and the runner', () => {
  it('gives each limit its unit and says what reaching it does', async () => {
    show()
    expect(await screen.findByText('3 of 30 runs')).toBeTruthy()
    expect(screen.getByText('$1.50 of $10.00 (US dollars)')).toBeTruthy()
    expect(screen.getByText(/no more scheduler runs start until midnight in your time zone/)).toBeTruthy()
  })

  it('says so when one is reached', async () => {
    file = { ...file, caps: { ...file.caps, monthlyUsd: { used: 10.2, limit: 10 } } }
    show()
    expect(await screen.findByText('Limit reached: no more scheduler runs until the 1st of next month.')).toBeTruthy()
  })

  it('lets the operator change a limit, refusing one that is not a number', async () => {
    const onChange = vi.fn()
    show({ limits: { concurrency: 2, allowUnpricedModels: false, onChange } })
    const field = await screen.findByRole('spinbutton', { name: 'Runs a day' })
    fireEvent.change(field, { target: { value: '0' } })
    fireEvent.blur(field)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText('A whole number of at least 1')).toBeTruthy()
    fireEvent.change(field, { target: { value: '12' } })
    fireEvent.blur(field)
    expect(onChange).toHaveBeenCalledWith({ runsPerDay: 12 })
  })

  it('says why runs wait for a model without a price, leaves the form usable, and lets only the operator allow them', async () => {
    const onChange = vi.fn()
    file = { ...file, runsHeld: 'The price of the model mystery is not known.' }
    const { unmount } = show({ limits: { concurrency: 2, allowUnpricedModels: false, onChange } })
    expect((await screen.findByRole('alert')).textContent).toBe('Scheduler runs are on hold. The price of the model mystery is not known.')
    expect((await control('Freeze window')).matches(':disabled')).toBe(false)
    const allow = screen.getByRole('switch', { name: 'Allow models without a known price' }) as HTMLInputElement
    expect(allow.checked).toBe(false)
    fireEvent.click(allow)
    expect(onChange).toHaveBeenCalledWith({ allowUnpricedModels: true })
    unmount()
    show({ member: true })
    expect((await screen.findByRole('alert')).textContent).toContain('on hold')
    expect(screen.queryByRole('switch', { name: 'Allow models without a known price' })).toBeNull()
  })

  it('passes on what the gateway warns of', async () => {
    file = { ...file, warnings: ['claude is not installed here, so runs are skipped until it is'] }
    show()
    expect((await screen.findByRole('alert')).textContent).toBe('claude is not installed here, so runs are skipped until it is.')
  })

  it('offers no such switch on a gateway that does not hold those runs', async () => {
    show({ limits: { concurrency: 2, allowUnpricedModels: false, onChange: vi.fn() } })
    await screen.findByRole('spinbutton', { name: 'Runs a day' })
    expect(screen.queryByRole('switch', { name: 'Allow models without a known price' })).toBeNull()
  })

  it('does not say no agent is allowed while one is chosen', async () => {
    const { unmount } = show()
    expect(await screen.findByText(/No agent is allowed to run the scheduler, so runs are plain sessions/)).toBeTruthy()
    unmount()
    file = { ...file, settings: { ...SETTINGS, employee: 'planner' } }
    show()
    expect(await screen.findByText(/No other agent is allowed to run the scheduler than the one named above/)).toBeTruthy()
    expect(screen.queryByText(/so runs are plain sessions/)).toBeNull()
  })

  it('shows a member no engine, model or agent to pick, and no limit to change', async () => {
    const { allowed: _allowed, ...own } = file
    file = own as CalendarConfigWire
    show({ member: true })
    expect(await screen.findByText(/Runs use the engine and model your operator has set/)).toBeTruthy()
    for (const name of ['Engine', 'Model', 'Agent', 'Time zone']) expect(screen.queryByRole('combobox', { name }), name).toBeNull()
    expect(screen.queryByRole('spinbutton')).toBeNull()
  })
})

describe('working time', () => {
  it('lists the schedules, and offers to delete only one that is not the default', async () => {
    show()
    expect(await screen.findByText('Mon 09:00–17:30')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete Work hours' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Make Any time the default' }))
    await waitFor(() => expect(writes).toContainEqual({ method: 'PATCH', url: '/api/calendar/settings', body: { defaultScheduleId: 'sch_b' } }))
  })

  it('saves a chosen time zone', async () => {
    show()
    await choose('Time zone', 'Europe/Paris')
    await waitFor(() => expect(writes).toContainEqual({ method: 'PATCH', url: '/api/calendar/settings', body: { timeZone: 'Europe/Paris' } }))
  })
})
