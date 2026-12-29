import { createRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { COMPOSER_SEND_IDLE_CLASS, COMPOSER_SEND_READY_CLASS, COMPOSER_TEXTAREA_CLASS, ComposerAttachButton, ComposerCard, ComposerSendButton } from '../composer-parts'

afterEach(cleanup)

describe('ComposerCard', () => {
  it('is the composer card, focused or quiet, and a press away from a control puts the caret in the field', () => {
    const ref = createRef<HTMLTextAreaElement>()
    render(
      <ComposerCard textareaRef={ref} data-testid="card">
        <textarea ref={ref} className={COMPOSER_TEXTAREA_CLASS} />
        <span data-testid="gap" />
      </ComposerCard>,
    )
    expect(screen.getByTestId('card').className).toContain('composer-card-active')
    fireEvent.pointerDown(screen.getByTestId('gap'))
    expect(document.activeElement).toBe(ref.current)
  })

  it('leaves a quiet card quiet, and a disabled one unfocused', () => {
    const ref = createRef<HTMLTextAreaElement>()
    render(
      <ComposerCard active={false} disabled textareaRef={ref} data-testid="card">
        <textarea ref={ref} />
      </ComposerCard>,
    )
    expect(screen.getByTestId('card').className).not.toContain('composer-card-active')
    fireEvent.pointerDown(screen.getByTestId('card'))
    expect(document.activeElement).not.toBe(ref.current)
  })
})

describe('ComposerCard presses that belong to what is inside', () => {
  function renderCard() {
    const ref = createRef<HTMLTextAreaElement>()
    render(
      <ComposerCard textareaRef={ref} data-testid="card">
        <ul role="listbox" data-testid="list"><li role="option" data-testid="option">assistant</li></ul>
        <p data-composer-keep data-testid="hint">Visible to members</p>
        <button type="button" data-testid="remove">Remove</button>
        <div data-testid="gap" />
        <textarea ref={ref} />
      </ComposerCard>,
    )
    return ref
  }

  it('does not cancel a press on a picker option, so the mousedown the picker chooses on still fires', () => {
    renderCard()
    // fireEvent returns false when the event was cancelled.
    expect(fireEvent.pointerDown(screen.getByTestId('option'))).toBe(true)
    expect(fireEvent.pointerDown(screen.getByTestId('list'))).toBe(true)
  })

  it('leaves a control and selectable text their own focus and selection', () => {
    const ref = renderCard()
    ;(screen.getByTestId('remove') as HTMLButtonElement).focus()
    expect(fireEvent.pointerDown(screen.getByTestId('remove'))).toBe(true)
    expect(fireEvent.pointerDown(screen.getByTestId('hint'))).toBe(true)
    expect(document.activeElement).not.toBe(ref.current)
  })

  it('still takes a press in the gaps', () => {
    const ref = renderCard()
    expect(fireEvent.pointerDown(screen.getByTestId('gap'))).toBe(false)
    expect(document.activeElement).toBe(ref.current)
  })
})

describe('the attach and send buttons', () => {
  it('attach is the chat\'s plus button and a press on it does not reach the card', () => {
    const onClick = vi.fn()
    const onCardPress = vi.fn()
    const ref = createRef<HTMLTextAreaElement>()
    render(
      <ComposerCard textareaRef={ref} onPointerDown={onCardPress}>
        <ComposerAttachButton onClick={onClick} testId="attach" />
        <textarea ref={ref} />
      </ComposerCard>,
    )
    const attach = screen.getByTestId('attach')
    expect(attach.getAttribute('aria-label')).toBe('Attach file')
    fireEvent.pointerDown(attach)
    expect(onCardPress).not.toHaveBeenCalled()
    fireEvent.click(attach)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('send is inert and muted with nothing to send, and the accent button with something', () => {
    const onSend = vi.fn()
    const { rerender } = render(<ComposerSendButton canSend={false} onSend={onSend} testId="send" />)
    const idle = screen.getByTestId('send') as HTMLButtonElement
    expect(idle.disabled).toBe(true)
    expect(idle.className).toContain(COMPOSER_SEND_IDLE_CLASS)
    rerender(<ComposerSendButton canSend onSend={onSend} testId="send" />)
    const ready = screen.getByTestId('send') as HTMLButtonElement
    expect(ready.disabled).toBe(false)
    expect(ready.className).toContain(COMPOSER_SEND_READY_CLASS)
    fireEvent.click(ready)
    expect(onSend).toHaveBeenCalledOnce()
  })
})
