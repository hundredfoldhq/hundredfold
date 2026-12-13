import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@/test/preload-dialogs'
import { ChatInput } from '../chat-input'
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
const sendButton = () => document.querySelector('button[data-send-mode]') as HTMLButtonElement

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); setPointer('fine'); Element.prototype.scrollIntoView = vi.fn() })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('canScheduleSend', () => {
  it('needs a draft and a chat, and is not a typed client command', () => {
    expect(canScheduleSend({ mode: 'send', hasSession: true, clientCommand: false })).toBe(true)
    expect(canScheduleSend({ mode: 'queue', hasSession: true, clientCommand: false })).toBe(true)
    expect(canScheduleSend({ mode: 'interrupt', hasSession: true, clientCommand: false })).toBe(true)
    expect(canScheduleSend({ mode: 'idle', hasSession: true, clientCommand: false })).toBe(false)
    expect(canScheduleSend({ mode: 'stop', hasSession: true, clientCommand: false })).toBe(false)
    expect(canScheduleSend({ mode: 'send', hasSession: false, clientCommand: false })).toBe(false)
    expect(canScheduleSend({ mode: 'send', hasSession: true, clientCommand: true })).toBe(false)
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
    fireEvent.click(screen.getByTestId('schedule-preset-tomorrow'))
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

  it('lifts the composer above the strip while the picker is open, and puts focus in the picker', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn().mockResolvedValue(undefined)} />)
    const bar = document.querySelector('[data-chat-composer]') as HTMLElement
    expect(bar.className).not.toContain('z-[13]')
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    const popover = await screen.findByTestId('schedule-popover')
    expect(bar.className).toContain('z-[13]')
    expect(bar.hasAttribute('data-picker-open')).toBe(true)
    await waitFor(() => expect(popover.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
    expect(bar.className).not.toContain('z-[13]')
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
    const input = screen.getByTestId('schedule-time')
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

  it('is not offered for a typed client command', () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('/new')
    expect((screen.getByTestId('schedule-chevron') as HTMLButtonElement).disabled).toBe(true)
  })

  it('closes on Escape and toggles from the chevron itself', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    draft('x')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    expect(await screen.findByTestId('schedule-popover')).toBeTruthy()
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await screen.findByTestId('schedule-popover')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('schedule-popover')).toBeNull())
  })
})

describe('on touch', () => {
  beforeEach(() => setPointer('coarse'))

  it('has no chevron; + opens a menu with Attach and Schedule, and Schedule is held until there is a draft', async () => {
    render(<ChatInput {...base} onSend={vi.fn()} onSchedule={vi.fn()} />)
    expect(screen.queryByTestId('schedule-chevron')).toBeNull()
    fireEvent.click(screen.getByLabelText('Attach or schedule'))
    expect(await screen.findByTestId('plus-menu')).toBeTruthy()
    expect(screen.getByTestId('plus-menu-attach')).toBeTruthy()
    expect(screen.getByTestId('plus-menu-schedule').getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByLabelText('Attach or schedule'))
    expect(screen.queryByTestId('plus-menu')).toBeNull()
    draft('hello')
    fireEvent.click(screen.getByLabelText('Attach or schedule'))
    fireEvent.click(await screen.findByTestId('plus-menu-schedule'))
    expect(await screen.findByTestId('schedule-sheet')).toBeTruthy()
    expect(screen.queryByTestId('plus-menu')).toBeNull()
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
