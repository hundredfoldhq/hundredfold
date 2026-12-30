import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Banner } from '../banner'
import { InlineMessage } from '../inline-message'

describe.each([['Banner', Banner], ['InlineMessage', InlineMessage]] as const)('%s', (_name, Message) => {
  it('announces an error as an alert and the rest as a status', () => {
    render(<><Message level="error">broke</Message><Message level="warning">look</Message></>)

    expect(screen.getByRole('alert').textContent).toBe('broke')
    expect(screen.getByRole('status').textContent).toBe('look')
  })

  it('lets a caller whose level says it wrongly name the role', () => {
    render(<Message level="warning" role="alert">refused</Message>)

    expect(screen.getByRole('alert').textContent).toBe('refused')
  })
})

describe('Banner', () => {
  it('offers its action, and a way to put it away only when it is given one', async () => {
    const onDismiss = vi.fn()
    const { rerender } = render(<Banner level="info" action={<button type="button">Reload</button>}>changed</Banner>)
    expect(screen.getByRole('button', { name: 'Reload' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()

    rerender(<Banner level="info" onDismiss={onDismiss}>changed</Banner>)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
