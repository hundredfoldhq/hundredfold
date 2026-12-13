import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ScheduledMessageWire } from '@/lib/api'
import { ScheduledBar } from '../scheduled-bar'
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
    sendNow: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined), ...over,
  }
}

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

  it('collapses and expands from the summary line', () => {
    render(<ScheduledBar scheduled={scheduledOf([row({ id: 'a' })])} now={clock} />)
    expect(screen.getByTestId('scheduled-row-a')).toBeTruthy()
    fireEvent.click(screen.getByTestId('scheduled-toggle'))
    expect(screen.queryByTestId('scheduled-row-a')).toBeNull()
    expect(screen.getByTestId('scheduled-summary')).toBeTruthy()
    fireEvent.click(screen.getByTestId('scheduled-toggle'))
    expect(screen.getByTestId('scheduled-row-a')).toBeTruthy()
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
