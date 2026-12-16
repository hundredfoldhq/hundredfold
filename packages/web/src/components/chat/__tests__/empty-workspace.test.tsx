import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { EmptyWorkspace } from '../empty-workspace'

afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__ })

function renderScreen(overrides: Partial<Parameters<typeof EmptyWorkspace>[0]> = {}) {
  const handlers = { onNewChat: vi.fn(), onReopen: vi.fn(), onOpenTodos: vi.fn() }
  render(<EmptyWorkspace {...handlers} {...overrides} />)
  return handlers
}

describe('the empty workspace screen', () => {
  it('names itself as a region and offers the three ways back in', () => {
    renderScreen()
    expect(screen.getByRole('region', { name: 'No tabs open' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /New chat/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Reopen closed tab/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Open Todos/ })).toBeTruthy()
  })

  it('runs the button\'s own action, and no other', () => {
    const handlers = renderScreen()
    fireEvent.click(screen.getByRole('button', { name: /New chat/ }))
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Reopen closed tab/ }))
    expect(handlers.onReopen).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Open Todos/ }))
    expect(handlers.onOpenTodos).toHaveBeenCalledTimes(1)
    expect(handlers.onNewChat).toHaveBeenCalledTimes(1)
  })

  it('offers no reopen when nothing can come back', () => {
    renderScreen({ onReopen: undefined })
    expect(screen.queryByRole('button', { name: /Reopen closed tab/ })).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(2)
  })

  it('takes focus on its first button, so the keyboard that closed the tab can open the next', () => {
    renderScreen()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /New chat/ }))
  })

  it('leaves focus where a person is already typing', () => {
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    renderScreen()
    expect(document.activeElement).toBe(field)
    field.remove()
  })

  it('shows no key labels in a browser, which keeps Mod+T and Mod+Shift+T for its own tabs', () => {
    renderScreen()
    expect(document.querySelectorAll('kbd')).toHaveLength(0)
  })

  it('shows the keys of the new tab and reopen shortcuts in the desktop app', () => {
    window.__HUNDREDFOLD_NATIVE__ = {} as never
    renderScreen()
    const keys = [...document.querySelectorAll('kbd')].map((node) => node.textContent ?? '')
    expect(keys).toHaveLength(2)
    expect(keys[0]).toMatch(/T$/)
    expect(keys[1]).toMatch(/T$/)
    expect(keys[1]).not.toBe(keys[0])
  })
})
