import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@/test/preload-dialogs'
import '@/test/preload-menus'
import { ChatInput } from '../chat-input'
import { restoreDraft } from '../use-chat-draft'
import { canScheduleSend, SCHEDULE_LONG_PRESS_MS } from '../send-button-mode'

/* Schedule message in the composer: the chevron beside Send on a pointer device, the long press on Send and the + menu on
 * touch. A draft is scheduled, not sent: the composer clears once the gateway has taken it and keeps the draft (with the
 * gateway's words) when it has not. */

vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const base = { disabled: false, loading: false, onNewSession: vi.fn(), onStatusRequest: vi.fn(), sessionId: 's1' }

function setPointer(kind: 'coarse' | 'fine') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: kind === 'coarse' && query === '(pointer: coarse)',
    media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }))
}
const composer = () => document.querySelector('textarea[data-chat-textarea]') as HTMLTextAreaElement
const draft = (text: string) => fireEvent.change(composer(), { target: { value: text } })
const attach = async (name: string) => {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'text/plain' })] } })
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Remove attachment' })).toHaveLength(1))
}
const sendButton = () => document.querySelector('button[data-send-mode]') as HTMLButtonElement

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); setPointer('fine'); Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('canScheduleSend', () => {
  it('needs a draft and a chat, and is not a typed client command', () => {
    expect(canScheduleSend({ mode: 'send', hasSession: true, clientCommand: false, hasText: true })).toBe(true)
    expect(canScheduleSend({ mode: 'queue', hasSession: true, clientCommand: false, hasText: true })).toBe(true)
    expect(canScheduleSend({ mode: 'interrupt', hasSession: true, clientCommand: false, hasText: true })).toBe(true)
    expect(canScheduleSend({ mode: 'idle', hasSession: true, clientCommand: false, hasText: true })).toBe(false)
    expect(canScheduleSend({ mode: 'stop', hasSession: true, clientCommand: false, hasText: true })).toBe(false)
    expect(canScheduleSend({ mode: 'send', hasSession: false, clientCommand: false, hasText: true })).toBe(false)
    expect(canScheduleSend({ mode: 'send', hasSession: true, clientCommand: true, hasText: true })).toBe(false)
    expect(canScheduleSend({ mode: 'send', hasSession: true, clientCommand: false, hasText: false })).toBe(false)
  })
})

describe('the chevron beside Send', () => {
  it('is absent without a scheduler (a chat that does not exist yet)', () => {
    render(<ChatInput {...base} sessionId={null} onSend={vi.fn()} />)
    expect(screen.queryByTestId('schedule-chevron')).toBeNull()
  })

  it('is disabled until there is a draft, and says why', () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    const chevron = screen.getByTestId('schedule-chevron') as HTMLButtonElement
    expect(chevron.disabled).toBe(true)
    expect(chevron.title).toBe('Write a message to schedule it')
    draft('remind me')
    expect(chevron.disabled).toBe(false)
    expect(chevron.getAttribute('aria-label')).toBe('Schedule message…')
  })

  it('opens the picker with the presets; a preset schedules the draft and clears the composer', async () => {
    const onSchedule = vi.fn().mockResolvedValue(undefined)
    const onSend = vi.fn()
    render(<ChatInput {...base} onSend={onSend} onSchedule={onSchedule} />)
    draft('  check the build  ')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    expect(await screen.findByTestId('schedule-popover')).toBeTruthy()
    fireEvent.click(await screen.findByTestId('schedule-preset-tomorrow'))
    await waitFor(() => expect(onSchedule).toHaveBeenCalledTimes(1))
    const [message, media, at] = onSchedule.mock.calls[0]
    expect(message).toBe('check the build')
    expect(media).toBeUndefined()
    const when = new Date(at)
    expect([when.getHours(), when.getMinutes()]).toEqual([9, 0])
    expect(when.getTime()).toBeGreaterThan(Date.now())
    await waitFor(() => expect(composer().value).toBe(''))
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('draws the popover on the app\'s popover layer, not in a stack of the composer\'s own, and puts focus in it', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn().mockResolvedValue(undefined)} />)
    const bar = document.querySelector('[data-chat-composer]') as HTMLElement
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    const popover = await screen.findByTestId('schedule-popover')
    // Portalled out of the composer, so the strips above it cannot cover it and it needs no z-index of its own.
    expect(bar.contains(popover)).toBe(false)
    expect(bar.className).not.toContain('z-[')
    expect(bar.hasAttribute('data-picker-open')).toBe(false)
    expect(within(popover).getByRole('dialog', { name: 'Schedule message' })).toBeTruthy()
    // The first quick time takes the focus (not merely the popover), so the arrow keys step through the choices from the start.
    const first = await screen.findByTestId('schedule-preset-hour')
    await waitFor(() => expect(document.activeElement).toBe(first))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
  })

  it('has a Cancel that closes the popover, schedules nothing and keeps the draft', async () => {
    const onSchedule = vi.fn().mockResolvedValue(undefined)
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={onSchedule} />)
    draft('keep me')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await screen.findByTestId('schedule-popover')
    fireEvent.click(await screen.findByTestId('schedule-cancel'))
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
    expect(onSchedule).not.toHaveBeenCalled()
    expect(composer().value).toBe('keep me')
  })

  it('returns focus to the chevron when Escape closes the picker', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('later')
    const chevron = screen.getByTestId('schedule-chevron')
    fireEvent.click(chevron)
    const popover = await screen.findByTestId('schedule-popover')
    await screen.findByTestId('schedule-preset-tomorrow')
    await waitFor(() => expect(popover.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(chevron))
  })

  it('refuses, at confirm, a time that passed while the Schedule picker was open', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 9, 10, 58) })
    const onSchedule = vi.fn().mockResolvedValue(undefined)
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={onSchedule} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await screen.findByTestId('schedule-popover')
    fireEvent.change(await screen.findByTestId('schedule-time'), { target: { value: '11:00' } })
    expect((screen.getByTestId('schedule-confirm') as HTMLButtonElement).disabled).toBe(false)
    vi.setSystemTime(new Date(2026, 11, 9, 11, 0, 30))
    fireEvent.click(screen.getByTestId('schedule-confirm'))
    expect(screen.getByRole('alert').textContent).toBe('That time has passed.')
    expect(onSchedule).not.toHaveBeenCalled()
    expect(composer().value).toBe('later')
  })

  it('closes the picker when Attach is pressed', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn().mockResolvedValue(undefined)} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await screen.findByTestId('schedule-popover')
    fireEvent.click(screen.getByLabelText('Attach file'))
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
  })

  it('schedules from the day and time with the Schedule button', async () => {
    const onSchedule = vi.fn().mockResolvedValue(undefined)
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={onSchedule} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await screen.findByTestId('schedule-popover')
    const input = await screen.findByTestId('schedule-time')
    // Tomorrow's date is always ahead: pick the last day of next month in the grid to stay clear of month ends.
    fireEvent.click(screen.getByLabelText('Next month'))
    fireEvent.click(screen.getByTestId('schedule-day-15'))
    fireEvent.change(input, { target: { value: '7:45' } })
    fireEvent.click(screen.getByTestId('schedule-confirm'))
    await waitFor(() => expect(onSchedule).toHaveBeenCalled())
    const when = new Date(onSchedule.mock.calls[0][2])
    expect([when.getDate(), when.getHours(), when.getMinutes()]).toEqual([15, 7, 45])
  })

  it("keeps the draft and says the gateway's words when it refuses", async () => {
    const onSchedule = vi.fn().mockRejectedValue(new Error('You already have 100 messages scheduled.'))
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={onSchedule} />)
    draft('keep me')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    fireEvent.click(await screen.findByTestId('schedule-preset-tomorrow'))
    expect((await screen.findByTestId('schedule-error')).textContent).toBe('You already have 100 messages scheduled.')
    expect(composer().value).toBe('keep me')
    expect(screen.getByTestId('schedule-popover')).toBeTruthy()
  })

  it('stays disabled for a draft of files alone, and says that text is needed', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    await attach('notes.txt')
    const chevron = screen.getByTestId('schedule-chevron') as HTMLButtonElement
    expect(chevron.disabled).toBe(true)
    expect(chevron.title).toBe('Add some text to schedule a message')
    draft('with words')
    expect(chevron.disabled).toBe(false)
    expect(chevron.title).toBe('Schedule message…')
  })

  it('is not offered for a typed client command', () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('/new')
    expect((screen.getByTestId('schedule-chevron') as HTMLButtonElement).disabled).toBe(true)
  })

  it('closes on Escape and toggles from the chevron itself', async () => {
    const user = userEvent.setup()
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('x')
    await user.click(screen.getByTestId('schedule-chevron'))
    expect(await screen.findByTestId('schedule-popover')).toBeTruthy()
    await user.click(screen.getByTestId('schedule-chevron'))
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
    await user.click(screen.getByTestId('schedule-chevron'))
    await screen.findByTestId('schedule-popover')
    await screen.findByTestId('schedule-preset-tomorrow')
    await waitFor(() => expect(screen.getByTestId('schedule-popover').contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
  })
})

describe('on touch', () => {
  beforeEach(() => setPointer('coarse'))

  it('has a clock beside Send in place of the chevron; + opens a menu with Attach and Schedule, and Schedule is held until there is a draft', async () => {
    const user = userEvent.setup()
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    expect(screen.queryByTestId('schedule-chevron')).toBeNull()
    expect((screen.getByTestId('schedule-clock') as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByLabelText('Attach or schedule'))
    expect(await screen.findByTestId('plus-menu')).toBeTruthy()
    expect(screen.getByTestId('plus-menu-attach')).toBeTruthy()
    expect(screen.getByTestId('plus-menu-schedule').getAttribute('aria-disabled')).toBe('true')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('plus-menu')).toBeNull())
    draft('hello')
    await user.click(screen.getByLabelText('Attach or schedule'))
    await user.click(await screen.findByTestId('plus-menu-schedule'))
    expect(await screen.findByTestId('schedule-sheet')).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId('plus-menu')).toBeNull())
  })

  it('the button beside Send is the Send later glyph (an up-arrow with a clock badge), never a bare clock, and keeps its accessible name', () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('hello')
    const button = screen.getByTestId('schedule-clock')
    expect(Array.from(button.querySelectorAll('[data-icon]')).map((i) => i.getAttribute('data-icon'))).toEqual(['SendArrow', 'Clock'])
    expect(button.getAttribute('aria-label')).toBe('Schedule message…')
  })

  it('opens the sheet from the clock beside Send once there is a draft', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('hello')
    const clock = screen.getByTestId('schedule-clock') as HTMLButtonElement
    expect(clock.disabled).toBe(false)
    fireEvent.click(clock)
    expect(await screen.findByTestId('schedule-sheet')).toBeTruthy()
  })

  it("the sheet's Cancel closes it, schedules nothing and keeps the draft", async () => {
    const onSchedule = vi.fn().mockResolvedValue(undefined)
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={onSchedule} />)
    draft('keep me')
    fireEvent.click(screen.getByTestId('schedule-clock'))
    await screen.findByTestId('schedule-sheet')
    fireEvent.click(await screen.findByTestId('schedule-cancel'))
    await waitFor(() => expect(screen.queryByTestId('schedule-sheet')).toBeNull())
    expect(onSchedule).not.toHaveBeenCalled()
    expect(composer().value).toBe('keep me')
  })

  it('holds Schedule in the + menu for files alone, with the line that says text is needed', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    await attach('notes.txt')
    await userEvent.setup().click(screen.getByLabelText('Attach or schedule'))
    const row = await screen.findByTestId('plus-menu-schedule')
    expect(row.getAttribute('aria-disabled')).toBe('true')
    expect(row.textContent).toContain('Add some text to schedule a message')
  })

  it('ignores the release of the long press that opened the sheet: only a fresh press inside it can confirm', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onSchedule = vi.fn().mockResolvedValue(undefined)
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={onSchedule} />)
    draft('hold me')
    fireEvent.pointerDown(sendButton(), { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(SCHEDULE_LONG_PRESS_MS + 20) })
    const confirm = await screen.findByTestId('schedule-confirm')
    // The finger lifts where the sheet now has its confirm: a press-generated click (detail 1) with no press begun inside the sheet.
    fireEvent.pointerUp(confirm, { pointerType: 'touch' })
    fireEvent.click(confirm, { detail: 1 })
    fireEvent.click(screen.getByTestId('schedule-preset-tomorrow'), { detail: 1 })
    expect(onSchedule).not.toHaveBeenCalled()
    expect(screen.getByTestId('schedule-sheet')).toBeTruthy()
    // A tap of its own commits.
    fireEvent.pointerDown(confirm, { pointerType: 'touch' })
    fireEvent.pointerUp(confirm, { pointerType: 'touch' })
    fireEvent.click(confirm, { detail: 1 })
    await waitFor(() => expect(onSchedule).toHaveBeenCalledTimes(1))
    expect(onSchedule.mock.calls[0][0]).toBe('hold me')
  })

  it('keeps + as plain attach when there is nothing to schedule to', () => {
    render(<ChatInput {...base} sessionId={null} onSend={vi.fn()} />)
    expect(screen.getByLabelText('Attach file')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Attach file'))
    expect(screen.queryByTestId('plus-menu')).toBeNull()
  })

  it('a long press on Send opens the sheet and does not send; a tap still sends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...base} onSend={onSend} onSchedule={vi.fn()} />)
    draft('hold me')
    fireEvent.pointerDown(sendButton(), { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(SCHEDULE_LONG_PRESS_MS + 20) })
    fireEvent.pointerUp(sendButton(), { pointerType: 'touch' })
    fireEvent.click(sendButton())
    expect(await screen.findByTestId('schedule-sheet')).toBeTruthy()
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('schedule-sheet')).toBeNull())

    fireEvent.pointerDown(sendButton(), { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(100) })
    fireEvent.pointerUp(sendButton(), { pointerType: 'touch' })
    fireEvent.click(sendButton())
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('schedule-sheet')).toBeNull()
  })

  it('does not open the sheet on a long press with nothing typed', () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    fireEvent.pointerDown(sendButton(), { pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(SCHEDULE_LONG_PRESS_MS + 20) })
    expect(screen.queryByTestId('schedule-sheet')).toBeNull()
  })
})

describe('an edit handed back to the draft', () => {
  it('shows the edited text ahead of what is already typed, with a one-line notice that clears on typing', async () => {
    render(<ChatInput {...base} sessionId="restore-1" onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('already here')
    act(() => restoreDraft('restore-1', 'my edit'))
    await waitFor(() => expect(composer().value).toBe('my edit\n\nalready here'))
    expect(screen.getByTestId('draft-restored-notice').textContent).toBe('That scheduled message is no longer scheduled. Your edit is back here as a draft.')
    draft('my edit\n\nalready here!')
    expect(screen.queryByTestId('draft-restored-notice')).toBeNull()
  })

  it('writes to the stored draft when no composer is showing that chat', () => {
    restoreDraft('restore-2', 'kept for later')
    render(<ChatInput {...base} sessionId="restore-2" onSend={vi.fn()} onSchedule={vi.fn()} />)
    expect(composer().value).toBe('kept for later')
  })
})
