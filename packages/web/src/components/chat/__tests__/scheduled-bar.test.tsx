import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScheduledMessageWire } from '@/lib/api'
import { ScheduledBar } from '../scheduled-bar'
import { COMPOSER_MEASURE_CLASS } from '../chat-composer-presentation'
import { requestScheduledEdit } from '../scheduled-edit-request'
import { act } from '@testing-library/react'
import type { ScheduledMessages } from '../use-scheduled-messages'

const NOW = new Date(2026, 11, 9, 10, 0) // a Wednesday
const clock = () => NOW
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()

function row(over: Partial<ScheduledMessageWire> & { id: string }): ScheduledMessageWire {
  return {
    sessionId: 's1', message: `Message ${over.id}`, attachments: [], sendAt: at(10, 9), status: 'pending',
    from: { kind: 'operator' }, createdAt: at(9, 8), updatedAt: at(9, 8), ...over,
  }
}

function scheduledOf(items: ScheduledMessageWire[], over: Partial<ScheduledMessages> = {}): ScheduledMessages {
  return {
    items, pendingCount: items.filter((r) => r.status === 'pending').length,
    reload: vi.fn().mockResolvedValue(undefined), edit: vi.fn().mockResolvedValue(undefined),
    sendNow: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined), trackEdit: vi.fn(), ...over,
  }
}

function setPointer(kind: 'coarse' | 'fine') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: kind === 'coarse' && query === '(pointer: coarse)',
    media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }))
}
afterEach(() => { vi.unstubAllGlobals() })

describe('the scheduled strip', () => {
  it('renders nothing with nothing scheduled', () => {
    const { container } = render(<ScheduledBar scheduled={scheduledOf([])} now={clock} />)
    expect(container.firstChild).toBeNull()
  })

  it('summarises the count and the soonest time, and lists each row with its time and text', () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a', sendAt: at(9, 18) }), row({ id: 'b', sendAt: at(14, 9), message: 'Second one' })])} now={clock} />)
    expect(screen.getByTestId('scheduled-summary').textContent).toBe('2 scheduled, next Today 18:00')
    const first = screen.getByTestId('scheduled-row-a')
    expect(within(first).getByTestId('scheduled-when').textContent).toBe('Today 18:00')
    expect(within(first).getByTestId('scheduled-preview').textContent).toBe('Message a')
    expect(within(screen.getByTestId('scheduled-row-b')).getByTestId('scheduled-when').textContent).toBe('Mon 09:00')
  })

  it("sits in the composer's measure box, so its surface is exactly as wide as the composer card below it", () => {
    const { container } = render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} now={clock} />)
    const measure = container.querySelector('[data-scheduled-measure]')
    expect(measure?.className).toBe(COMPOSER_MEASURE_CLASS)
    // No inset of its own outside that box: the side padding is the composer's, not added on top of it.
    expect(container.querySelector('[data-scheduled-bar]')?.className).not.toMatch(/\bpx-/)
  })

  it('collapses and expands from the summary line', () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} now={clock} />)
    expect(screen.getByTestId('scheduled-row-a')).toBeTruthy()
    fireEvent.click(screen.getByTestId('scheduled-toggle'))
    expect(screen.queryByTestId('scheduled-row-a')).toBeNull()
    expect(screen.getByTestId('scheduled-summary')).toBeTruthy()
    fireEvent.click(screen.getByTestId('scheduled-toggle'))
    expect(screen.getByTestId('scheduled-row-a')).toBeTruthy()
  })

  it('opens with its rows on a pointer device', () => {
    setPointer('fine')
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' }), row({ id: 'b' })])} now={clock} />)
    expect(screen.getByTestId('scheduled-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('scheduled-row-a')).toBeTruthy()
  })

  it('opens collapsed to its summary line on a phone, and expands on a tap', () => {
    setPointer('coarse')
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' }), row({ id: 'b' })])} now={clock} />)
    expect(screen.getByTestId('scheduled-toggle').getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByTestId('scheduled-summary').textContent).toBe('2 scheduled, next Tomorrow 09:00')
    expect(screen.queryByTestId('scheduled-row-a')).toBeNull()
    fireEvent.click(screen.getByTestId('scheduled-toggle'))
    expect(screen.getByTestId('scheduled-row-a')).toBeTruthy()
  })

  it('opens expanded on a phone when a message failed, so it is seen', () => {
    setPointer('coarse')
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' }), row({ id: 'f', status: 'failed', error: 'The chat is gone.' })])} now={clock} />)
    expect(screen.getByTestId('scheduled-toggle').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('scheduled-row-f')).toBeTruthy()
  })

  it('Send now and Cancel call the list, and say a refusal in the row', async () => {
    const sendNow = vi.fn().mockRejectedValueOnce(new Error('The chat is gone.')).mockResolvedValue(undefined)
    const remove = vi.fn().mockResolvedValue(undefined)
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })], { sendNow, remove })} now={clock} />)
    const rowA = screen.getByTestId('scheduled-row-a')
    fireEvent.click(within(rowA).getByTestId('scheduled-send-now'))
    expect((await within(rowA).findByRole('alert')).textContent).toBe('The chat is gone.')
    fireEvent.click(within(rowA).getByTestId('scheduled-send-now'))
    await waitFor(() => expect(sendNow).toHaveBeenCalledTimes(2))
    expect(within(rowA).queryByRole('alert')).toBeNull()
    fireEvent.click(within(rowA).getByTestId('scheduled-cancel'))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('a'))
  })

  it('names the next time from the first pending row, not one that is already sending', () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a', status: 'sending', sendAt: at(9, 9) }), row({ id: 'b', sendAt: at(9, 18) })])} now={clock} />)
    expect(screen.getByTestId('scheduled-summary').textContent).toBe('2 scheduled, next Today 18:00')
  })

  it('says a failed row\'s refusal once when Send now is refused with the same words', async () => {
    const sendNow = vi.fn().mockRejectedValue(new Error('The chat is gone.'))
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a', status: 'failed', error: 'The chat is gone.' })], { sendNow })} now={clock} />)
    const rowA = screen.getByTestId('scheduled-row-a')
    expect(within(rowA).getAllByText('The chat is gone.')).toHaveLength(1)
    const retry = within(rowA).queryByTestId('scheduled-send-now')
    if (retry) fireEvent.click(retry)
    await waitFor(() => expect(within(rowA).getAllByText('The chat is gone.')).toHaveLength(1))
  })

  it('Edit changes the text and the time through the picker, and saves only what changed', async () => {
    const edit = vi.fn().mockResolvedValue(undefined)
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a', sendAt: at(10, 9) })], { edit })} now={clock} />)
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    const text = screen.getByTestId('scheduled-edit-text') as HTMLTextAreaElement
    expect(text.value).toBe('Message a')
    expect((screen.getByTestId('scheduled-edit-save') as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(text, { target: { value: 'Message a, edited' } })
    fireEvent.click(screen.getByTestId('scheduled-edit-save'))
    await waitFor(() => expect(edit).toHaveBeenCalledWith('a', { message: 'Message a, edited' }))
    expect(screen.queryByTestId('scheduled-editor')).toBeNull()

    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.click(screen.getByTestId('scheduled-edit-when'))
    fireEvent.click(await screen.findByTestId('scheduled-edit-preset-evening'))
    expect(screen.getByTestId('scheduled-edit-when').textContent).toBe('Today 18:00')
    fireEvent.click(screen.getByTestId('scheduled-edit-save'))
    await waitFor(() => expect(edit).toHaveBeenLastCalledWith('a', { sendAt: at(9, 18) }))
  })

  it('keeps the editor open with the refusal when a save fails, and Discard leaves the row as it was', async () => {
    const edit = vi.fn().mockRejectedValue(new Error('That time has passed: send it now instead.'))
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })], { edit })} now={clock} />)
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.change(screen.getByTestId('scheduled-edit-text'), { target: { value: 'changed' } })
    fireEvent.click(screen.getByTestId('scheduled-edit-save'))
    expect((await screen.findByRole('alert')).textContent).toBe('That time has passed: send it now instead.')
    expect(screen.getByTestId('scheduled-editor')).toBeTruthy()
    fireEvent.click(screen.getByTestId('scheduled-edit-discard'))
    expect(screen.queryByTestId('scheduled-editor')).toBeNull()
    expect(screen.getByTestId('scheduled-preview').textContent).toBe('Message a')
  })

  it('a failed row says why and offers Dismiss only', async () => {
    const remove = vi.fn().mockResolvedValue(undefined)
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'f', status: 'failed', error: 'The chat was deleted.', sendAt: at(8, 9) })], { remove })} now={clock} />)
    const failed = screen.getByTestId('scheduled-row-f')
    expect(failed.textContent).toContain('Not sent')
    expect(failed.textContent).toContain('The chat was deleted.')
    expect(within(failed).queryByTestId('scheduled-edit')).toBeNull()
    expect(within(failed).queryByTestId('scheduled-send-now')).toBeNull()
    expect(screen.getByTestId('scheduled-summary').textContent).toBe('1 not sent')
    fireEvent.click(within(failed).getByTestId('scheduled-dismiss'))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('f'))
  })

  it('a row being delivered shows no actions; a session sender is named', () => {
    render(<ScheduledBar scheduled={scheduledOf([
      row({ id: 'x', status: 'sending' }),
      row({ id: 'y', from: { kind: 'session', sessionId: 'o', employee: 'builder' } }),
    ])} now={clock} />)
    const sending = screen.getByTestId('scheduled-row-x')
    expect(within(sending).getByTestId('scheduled-when').textContent).toBe('Sending…')
    expect(within(sending).queryByTestId('scheduled-cancel')).toBeNull()
    expect(screen.getByTestId('scheduled-row-y').textContent).toContain('from builder')
  })
})

describe('the strip beside the composer, with an edit open', () => {
  it('caps its height and keeps the editor in view while the time picker is open, so the composer is not pushed off the pane', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} now={clock} />)
    const list = screen.getByTestId('scheduled-list')
    expect(list.className).toContain('max-h-[50dvh]')
    expect(list.className).toContain('overflow-y-auto')
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.click(screen.getByTestId('scheduled-edit-when'))
    expect(screen.getAllByTestId('scheduled-edit-picker').length).toBeGreaterThan(0)
    // The cap holds while the picker is open (it used to be lifted, and the strip grew past the pane).
    expect(list.className).toContain('max-h-[50dvh]')
    expect(list.className).not.toContain('max-h-none')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByTestId('scheduled-editor'))
  })

  it("the edit's time picker has a Cancel that closes it and keeps the time the row had, and its Set time button is not widened by the time", async () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a', sendAt: at(10, 9) })])} now={clock} />)
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.click(screen.getByTestId('scheduled-edit-when'))
    fireEvent.click(await screen.findByTestId('scheduled-edit-preset-evening'))
    fireEvent.click(screen.getByTestId('scheduled-edit-when'))
    // The confirm button shares its row with Cancel in a narrow popover; the chosen time is on the field and in the note.
    expect(screen.getByTestId('scheduled-edit-confirm').textContent).toBe('Set time')
    fireEvent.click(await screen.findByTestId('scheduled-edit-cancel'))
    expect(screen.queryByTestId('scheduled-edit-picker')).toBeNull()
    expect(screen.getByTestId('scheduled-edit-when').textContent).toBe('Today 18:00')
    expect((screen.getByTestId('scheduled-edit-save') as HTMLButtonElement).disabled).toBe(false)
  })

  it('takes focus into the time picker when it opens', async () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} now={clock} />)
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.click(screen.getByTestId('scheduled-edit-when'))
    const picker = screen.getAllByTestId('scheduled-edit-picker')[0]
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true))
  })

  it('reports the text being edited, and stops reporting once it is saved or discarded', async () => {
    const trackEdit = vi.fn()
    const edit = vi.fn().mockResolvedValue(undefined)
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a', message: 'original' })], { trackEdit, edit })} now={clock} />)
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.change(screen.getByTestId('scheduled-edit-text'), { target: { value: 'changed' } })
    expect(trackEdit).toHaveBeenLastCalledWith('a', { text: 'changed', original: 'original' })
    fireEvent.click(screen.getByTestId('scheduled-edit-save'))
    await waitFor(() => expect(trackEdit).toHaveBeenLastCalledWith('a', null))
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.click(screen.getByTestId('scheduled-edit-discard'))
    expect(trackEdit).toHaveBeenLastCalledWith('a', null)
  })

  it("the edit's time picker refuses, at confirm, a time that passed while it was open", () => {
    let now = new Date(2026, 11, 9, 10, 58)
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} now={() => now} />)
    fireEvent.click(screen.getByTestId('scheduled-edit'))
    fireEvent.click(screen.getByTestId('scheduled-edit-when'))
    fireEvent.click(screen.getByTestId('scheduled-edit-day-9'))
    fireEvent.change(screen.getByTestId('scheduled-edit-time'), { target: { value: '11:00' } })
    expect((screen.getByTestId('scheduled-edit-confirm') as HTMLButtonElement).disabled).toBe(false)
    now = new Date(2026, 11, 9, 11, 0, 30)
    fireEvent.click(screen.getByTestId('scheduled-edit-confirm'))
    expect(screen.getByRole('alert').textContent).toBe('That time has passed.')
    // Nothing was picked: the editor still shows the row's own time and has nothing to save.
    expect(screen.getAllByTestId('scheduled-edit-picker').length).toBeGreaterThan(0)
    expect((screen.getByTestId('scheduled-edit-save') as HTMLButtonElement).disabled).toBe(true)
  })

  it("opens a row's editor when the context inspector asks, expanding a collapsed strip", () => {
    setPointer('coarse') // a phone opens the strip collapsed
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' }), row({ id: 'b', message: 'Second one' })])} sessionId="s1" now={clock} />)
    expect(screen.queryByTestId('scheduled-list')).toBeNull()
    act(() => { requestScheduledEdit('s1', 'b') })
    expect(screen.getByTestId('scheduled-list')).toBeTruthy()
    const editor = within(screen.getByTestId('scheduled-row-b')).getByTestId('scheduled-editor')
    expect((within(editor).getByTestId('scheduled-edit-text') as HTMLTextAreaElement).value).toBe('Second one')
    expect(within(screen.getByTestId('scheduled-row-a')).queryByTestId('scheduled-editor')).toBeNull()
  })

  it('drops a request for a message that is no longer listed, so a later one with that id is not opened by it', () => {
    const { rerender } = render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} sessionId="s2" now={clock} />)
    act(() => { requestScheduledEdit('s2', 'gone') })
    expect(screen.queryByTestId('scheduled-editor')).toBeNull()
    rerender(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' }), row({ id: 'gone' })])} sessionId="s2" now={clock} />)
    expect(screen.queryByTestId('scheduled-editor')).toBeNull()
  })

  it('does not open the editor for a message that failed after the inspector listed it', () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'f', status: 'failed', error: 'Could not deliver' })])} sessionId="s3" now={clock} />)
    act(() => { requestScheduledEdit('s3', 'f') })
    expect(screen.queryByTestId('scheduled-editor')).toBeNull()
    expect(screen.getByTestId('scheduled-dismiss')).toBeTruthy()
  })
})
