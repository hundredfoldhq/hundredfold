import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { forwardRef, useImperativeHandle } from 'react'

// The phone console (m-console): ‹ Consoles, the output, the input and the key row. Keys go to the terminal
// through its own input path (CliTerminalHandle.sendInput), the one socket the terminal holds.

const sent = vi.hoisted(() => ({ input: [] as string[], mounted: 0 }))

vi.mock('@/components/cli-terminal', () => ({
  CliTerminal: forwardRef(function CliTerminal({ sessionId }: { sessionId: string }, ref) {
    useImperativeHandle(ref, () => ({ sendKey: vi.fn(), sendInput: (data: string) => sent.input.push(data) }), [])
    sent.mounted += 1
    return <div data-testid="output" data-session={sessionId} />
  }),
}))
vi.mock('@/components/consoles/console-details', () => ({
  ConsoleDetails: ({ sessionId }: { sessionId: string }) => <dl data-testid="details" data-session={sessionId} />,
}))

import { PhoneConsole, ctrlChar, keyRowInput } from '../phone-console'

function renderPhone(onBack = vi.fn()) {
  render(
    <div style={{ width: 390, height: 844 }}>
      <PhoneConsole sessionId="term-1" title="export tests" onBack={onBack} />
    </div>,
  )
  return onBack
}

const keys = () => screen.getByRole('toolbar', { name: 'Terminal keys' })
const key = (name: string) => within(keys()).getByRole('button', { name })
const line = () => screen.getByRole('textbox', { name: 'Type into the console' })

beforeEach(() => {
  sent.input = []
  sent.mounted = 0
})

describe('the phone console', () => {
  it('has a back control to Consoles, the title, the output and the input', async () => {
    const onBack = renderPhone()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Consoles' }))
    expect(onBack).toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'export tests' })).toBeTruthy()
    expect((await screen.findByTestId('output')).getAttribute('data-session')).toBe('term-1')
    expect(line()).toBeTruthy()
  })

  it('sends Esc, Tab, ↑, ↓ and ^C from the key row, in that order on screen with Ctrl', async () => {
    renderPhone()
    await screen.findByTestId('output')
    expect(within(keys()).getAllByRole('button').map((el) => el.getAttribute('aria-label')))
      .toEqual(['Escape', 'Tab', 'Control', 'Up arrow', 'Down arrow', 'Control C: interrupt'])
    for (const name of ['Escape', 'Tab', 'Up arrow', 'Down arrow', 'Control C: interrupt']) fireEvent.click(key(name))
    expect(sent.input).toEqual(['\x1b', '\t', '\x1b[A', '\x1b[B', '\x03'])
  })

  it('latches Ctrl for the next key only, from the row or the keyboard', async () => {
    renderPhone()
    await screen.findByTestId('output')
    fireEvent.click(key('Control'))
    expect(key('Control').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(key('Up arrow'))
    expect(key('Control').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(key('Up arrow'))
    // Ctrl, then a letter typed on the phone's keyboard: the control character goes at once, not into the line.
    fireEvent.click(key('Control'))
    fireEvent.change(line(), { target: { value: 'd' } })
    expect((line() as HTMLInputElement).value).toBe('')
    fireEvent.change(line(), { target: { value: 'ls' } })
    fireEvent.submit(line().closest('form')!)
    expect(sent.input).toEqual(['\x1b[1;5A', '\x1b[A', '\x04', 'ls\r'])
    expect((line() as HTMLInputElement).value).toBe('')
  })

  it('gives every key and control a target of at least 44px', async () => {
    renderPhone()
    await screen.findByTestId('output')
    const targets = [...within(keys()).getAllByRole('button'), screen.getByRole('button', { name: 'Back to Consoles' }), screen.getByRole('button', { name: 'Run' })]
    for (const target of targets) {
      expect(parseFloat(target.style.minHeight), target.getAttribute('aria-label')!).toBeGreaterThanOrEqual(44)
      expect(parseFloat(target.style.minWidth), target.getAttribute('aria-label')!).toBeGreaterThanOrEqual(44)
    }
  })

  it('holds one terminal, so one socket', async () => {
    renderPhone()
    await screen.findByTestId('output')
    expect(screen.getAllByTestId('output')).toHaveLength(1)
  })
})

describe('key row input', () => {
  it('turns a key into what the terminal reads, Ctrl-modified where Ctrl means something', () => {
    expect(keyRowInput('esc', false)).toBe('\x1b')
    expect(keyRowInput('tab', true)).toBe('\t')
    expect(keyRowInput('down', true)).toBe('\x1b[1;5B')
    expect(keyRowInput('interrupt', true)).toBe('\x03')
  })

  it('maps a typed character to its control character', () => {
    expect(ctrlChar('c')).toBe('\x03')
    expect(ctrlChar('Z')).toBe('\x1a')
    expect(ctrlChar('[')).toBe('\x1b')
    expect(ctrlChar(' ')).toBe('\x00')
    expect(ctrlChar('?')).toBe('\x7f')
    expect(ctrlChar('é')).toBeNull()
  })
})
