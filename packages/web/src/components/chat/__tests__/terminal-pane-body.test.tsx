import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// A console tab is its terminal alone (its details are in the pane's context inspector); on a phone it is the phone console.

vi.mock('@/components/cli-terminal', () => ({
  CliTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal" data-session={sessionId} />,
}))
vi.mock('@/components/consoles/phone-console', () => ({
  PhoneConsole: ({ sessionId }: { sessionId: string }) => <div data-testid="phone-console" data-session={sessionId} />,
}))

import { TerminalPaneBody } from '../terminal-pane-body'

const desktopWidth = window.innerWidth
afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: desktopWidth }) })

describe('TerminalPaneBody', () => {
  it('is the phone console at phone width, with no second terminal', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    render(<TerminalPaneBody sessionId="term-1" />)
    expect(screen.getByTestId('phone-console').getAttribute('data-session')).toBe('term-1')
    expect(screen.queryByTestId('terminal')).toBeNull()
  })

  it('is the terminal alone, filling the pane: no details above it', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
    const { container } = render(<TerminalPaneBody sessionId="term-1" />)
    const terminal = await screen.findByTestId('terminal')
    expect(terminal.getAttribute('data-session')).toBe('term-1')
    expect(container.querySelector('[data-console-details]')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Console details' })).toBeNull()
  })
})
