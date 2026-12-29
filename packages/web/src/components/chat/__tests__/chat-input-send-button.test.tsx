import '@/test/preload-dialogs'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatInput } from '../chat-input'
import { SEND_DELIVERY_STORAGE_KEY } from '../send-delivery'
import { sendButtonMode } from '../send-button-mode'

vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const base = { disabled: false, onNewSession: vi.fn(), onStatusRequest: vi.fn() }

async function chooseDelivery(label: 'Queue' | 'Send now') {
  await userEvent.click(screen.getByRole('combobox', { name: 'Delivery for the next message' }))
  await userEvent.click(await screen.findByRole('option', { name: label }))
}

function draft(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}

/** The round action button, found by its mode attribute so each state is asserted on the same element. */
function button() {
  return document.querySelector('button[data-send-mode]') as HTMLButtonElement
}

/** The glyph the button is showing (the others sit crossfaded out at opacity 0). */
function shown(btn: HTMLElement) {
  const el = btn.querySelector('[data-glyph][data-active="true"]') as HTMLElement
  return { glyph: el.dataset.glyph, icons: Array.from(el.querySelectorAll('[data-icon]')).map((i) => i.getAttribute('data-icon')) }
}

beforeEach(() => { sessionStorage.clear(); localStorage.clear() })
afterEach(() => { vi.restoreAllMocks() })

describe('sendButtonMode', () => {
  it.each([
    [{ running: false, canInterrupt: true, hasContent: false, delivery: 'queue' }, 'idle'],
    [{ running: false, canInterrupt: true, hasContent: true, delivery: 'now' }, 'send'],
    [{ running: true, canInterrupt: true, hasContent: false, delivery: 'now' }, 'stop'],
    [{ running: true, canInterrupt: false, hasContent: false, delivery: 'now' }, 'idle'],
    [{ running: true, canInterrupt: true, hasContent: true, delivery: 'queue' }, 'queue'],
    [{ running: true, canInterrupt: true, hasContent: true, delivery: 'now' }, 'interrupt'],
  ] as const)('%j -> %s', (input, expected) => {
    expect(sendButtonMode(input)).toBe(expected)
  })
})

describe('composer send button', () => {
  it('idle: up arrow, inert, labelled Send message', () => {
    render(<ChatInput {...base} loading={false} onSend={vi.fn()} onInterrupt={vi.fn()} sessionId="s1" />)
    const btn = button()
    expect(btn.dataset.sendMode).toBe('idle')
    expect(btn.disabled).toBe(true)
    expect(btn.getAttribute('aria-label')).toBe('Send message')
    expect(btn.className).not.toMatch(/system-red/)
    expect(shown(btn)).toEqual({ glyph: 'arrow', icons: ['SendArrow'] })
  })

  it('idle with a draft: plain accent send, not red', () => {
    render(<ChatInput {...base} loading={false} onSend={vi.fn()} onInterrupt={vi.fn()} sessionId="s1" />)
    draft('hello')
    const btn = button()
    expect(btn.dataset.sendMode).toBe('send')
    expect(btn.disabled).toBe(false)
    expect(btn.className).toMatch(/bg-\[var\(--accent\)\]/)
    expect(btn.className).not.toMatch(/system-red/)
  })

  it('running with nothing typed: the red stop square, and it interrupts', () => {
    const onInterrupt = vi.fn()
    render(<ChatInput {...base} loading onSend={vi.fn()} onInterrupt={onInterrupt} sessionId="s1" />)
    const btn = button()
    expect(btn.dataset.sendMode).toBe('stop')
    expect(shown(btn).glyph).toBe('stop')
    expect(btn.getAttribute('aria-label')).toBe('Stop')
    expect(btn.getAttribute('title')).toBe('Stop')
    fireEvent.click(btn)
    expect(onInterrupt).toHaveBeenCalledTimes(1)
  })

  it('running + typed + delivery queue: a queue list (not a clock), accent not red, queues', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    const onInterrupt = vi.fn()
    render(<ChatInput {...base} loading onSend={onSend} onInterrupt={onInterrupt} sessionId="s1" />)
    draft('later')
    const btn = button()
    expect(btn.dataset.sendMode).toBe('queue')
    expect(btn.getAttribute('aria-label')).toBe('Queue message')
    expect(btn.getAttribute('title')).toMatch(/^Queue message/)
    expect(shown(btn)).toEqual({ glyph: 'queue', icons: ['Queue'] })
    expect(btn.className).not.toMatch(/system-red/)
    expect(btn.className).toMatch(/--accent/)

    fireEvent.click(btn)
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0][2]).toBe(false)
    expect(onInterrupt).not.toHaveBeenCalled()
  })

  it('running + typed + delivery now: send plane with a cross, red, interrupts on send', async () => {
    localStorage.setItem(SEND_DELIVERY_STORAGE_KEY, 'now')
    const onSend = vi.fn().mockResolvedValue(true)
    render(<ChatInput {...base} loading onSend={onSend} onInterrupt={vi.fn()} sessionId="s1" />)
    draft('now please')
    const btn = button()
    expect(btn.dataset.sendMode).toBe('interrupt')
    expect(btn.getAttribute('aria-label')).toBe('Interrupt and send')
    expect(btn.getAttribute('title')).toMatch(/^Interrupt and send/)
    expect(shown(btn)).toEqual({ glyph: 'interrupt', icons: ['Send', 'X'] })
    expect(btn.className).toMatch(/system-red/)
    expect(btn.className).not.toMatch(/bg-\[var\(--accent\)\]/)

    fireEvent.click(btn)
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    expect(onSend.mock.calls[0][2]).toBe(true)
  })

  it('every send control state, Send later included, shows a different icon', () => {
    const icons = new Map<string, string>()
    const record = (name: string) => {
      const el = button().querySelector('[data-glyph][data-active="true"]') as HTMLElement
      const own = Array.from(el.querySelectorAll('[data-icon]')).map((i) => i.getAttribute('data-icon'))
      // The stop square is an inline svg without a name: key it by its glyph.
      icons.set(name, own.length ? own.join('+') : el.dataset.glyph!)
    }
    for (const [name, loading, delivery, text] of [
      ['send', false, 'queue', 'x'],
      ['queue', true, 'queue', 'x'],
      ['interrupt', true, 'now', 'x'],
      ['stop', true, 'queue', ''],
    ] as const) {
      sessionStorage.clear() // each state starts from an empty draft
      localStorage.setItem(SEND_DELIVERY_STORAGE_KEY, delivery)
      const { unmount } = render(<ChatInput {...base} loading={loading} onSend={vi.fn()} onInterrupt={vi.fn()} onSchedule={vi.fn()} sessionId="s1" />)
      if (text) draft(text)
      record(name)
      if (name === 'send') {
        const later = screen.getByTestId('schedule-chevron').querySelector('[data-glyph="send-later"]') as HTMLElement
        icons.set('later', Array.from(later.querySelectorAll('[data-icon]')).map((i) => i.getAttribute('data-icon')).join('+'))
      }
      unmount()
    }
    expect(Object.fromEntries(icons)).toEqual({ send: 'SendArrow', later: 'SendArrow+Clock', queue: 'Queue', interrupt: 'Send+X', stop: 'stop' })
    expect(new Set(icons.values()).size).toBe(5)
    // Neither Queue nor Send later is a bare clock.
    expect(icons.get('queue')).not.toBe('Clock')
    expect(icons.get('later')).not.toBe('Clock')
  })

  it('the four running/idle states each show a different glyph set', () => {
    const seen = new Map<string, string>()
    for (const [loading, delivery, text] of [
      [false, 'queue', ''],
      [true, 'queue', ''],
      [true, 'now', 'x'],
      [true, 'queue', 'x'],
    ] as const) {
      localStorage.setItem(SEND_DELIVERY_STORAGE_KEY, delivery)
      const { unmount } = render(<ChatInput {...base} loading={loading} onSend={vi.fn()} onInterrupt={vi.fn()} sessionId="s1" />)
      if (text) draft(text)
      seen.set(button().dataset.sendMode!, button().className)
      unmount()
    }
    expect([...seen.keys()].sort()).toEqual(['idle', 'interrupt', 'queue', 'stop'])
    expect(new Set(seen.values()).size).toBe(4)
  })

  it('switching the delivery select changes the icon live, with no stale state', async () => {
    render(<ChatInput {...base} loading onSend={vi.fn()} onInterrupt={vi.fn()} sessionId="s1" />)
    draft('hello')
    expect(button().dataset.sendMode).toBe('queue')
    await chooseDelivery('Send now')
    expect(button().dataset.sendMode).toBe('interrupt')
    await chooseDelivery('Queue')
    expect(button().dataset.sendMode).toBe('queue')
  })

  it('the turn finishing mid-typing returns to a plain send; starting again goes back to queue', () => {
    const onSend = vi.fn()
    const onInterrupt = vi.fn()
    const { rerender } = render(<ChatInput {...base} loading onSend={onSend} onInterrupt={onInterrupt} sessionId="s1" />)
    draft('hello')
    expect(button().dataset.sendMode).toBe('queue')
    rerender(<ChatInput {...base} loading={false} onSend={onSend} onInterrupt={onInterrupt} sessionId="s1" />)
    expect(button().dataset.sendMode).toBe('send')
    expect(button().getAttribute('aria-label')).toBe('Send message')
    rerender(<ChatInput {...base} loading onSend={onSend} onInterrupt={onInterrupt} sessionId="s1" />)
    expect(button().dataset.sendMode).toBe('queue')
  })

  it('after a send the draft clears and the button returns to stop (running) or idle', async () => {
    const onSend = vi.fn().mockResolvedValue(true)
    const onInterrupt = vi.fn()
    const { rerender } = render(<ChatInput {...base} loading onSend={onSend} onInterrupt={onInterrupt} sessionId="s1" />)
    draft('queue me')
    expect(button().dataset.sendMode).toBe('queue')
    fireEvent.click(button())
    await waitFor(() => expect(button().dataset.sendMode).toBe('stop'))
    expect(button().getAttribute('aria-label')).toBe('Stop')
    expect(shown(button()).glyph).toBe('stop')
    rerender(<ChatInput {...base} loading={false} onSend={onSend} onInterrupt={onInterrupt} sessionId="s1" />)
    expect(button().dataset.sendMode).toBe('idle')
  })

  it('a running turn with no interrupt handler and no draft stays inert', () => {
    render(<ChatInput {...base} loading onSend={vi.fn()} sessionId="s1" />)
    expect(button().dataset.sendMode).toBe('idle')
    expect(button().disabled).toBe(true)
  })
})
