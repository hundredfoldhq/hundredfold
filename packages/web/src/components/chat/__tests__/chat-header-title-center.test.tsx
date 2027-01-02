import { describe, expect, it, vi } from 'vitest'
import { render, within } from '@testing-library/react'

import { ChatHeaderPills } from '../chat-tabs'

describe('the chat header', () => {
  it('puts the desktop actions in one pill: compose and more', () => {
    render(<ChatHeaderPills title="Standup" onNew={vi.fn()} />)
    const actions = document.querySelector<HTMLElement>('[data-chat-desktop-actions]')!
    expect(actions.children).toHaveLength(1)
    expect(within(actions).getByRole('button', { name: 'New chat' })).toBeTruthy()
  })

  it('draws nothing where every pane brings its own', () => {
    const { container } = render(<ChatHeaderPills title="Standup" onNew={vi.fn()} hideDesktop />)
    expect(container.childElementCount).toBe(0)
  })
})
