import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { forwardRef, type HTMLAttributes } from 'react'
import { TabPreview, TabPreviewTrigger } from '../tab-preview'
import { fileTabId } from '../file-tab'
import { todoTabId } from '../core-tab-ids'

vi.mock('@/hooks/use-sessions', () => ({
  useSessions: () => ({ data: [{ id: 's1', title: 'Nightly export', employee: 'kavya', status: 'running', lastActivity: new Date(Date.now() - 3 * 60_000).toISOString(), workItemId: 'PLT-214' }] }),
}))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [{ name: 'kavya', displayName: 'Kavya Nair' }] } }) }))
vi.mock('@/lib/todo-preview', () => ({
  useTodoPreview: (id: string) => ({ data: id === 'PLT-214' ? { workItem: { id, title: 'Nightly export times out', status: 'executing' } } : undefined }),
}))

const Tab = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>((props, ref) => <div ref={ref} role="tab" tabIndex={0} {...props} />)

function setHover(can: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({ matches: can, media: query, addEventListener: () => {}, removeEventListener: () => {} }),
  })
}

const original = window.matchMedia
beforeEach(() => setHover(true))
afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: original }) })

function mount(id: string, title: string, filePath?: string) {
  render(
    <>
      <TabPreview tab={{ id, title, filePath }}><TabPreviewTrigger><Tab aria-label={title} /></TabPreviewTrigger></TabPreview>
      <button type="button">elsewhere</button>
    </>,
  )
  return screen.getByRole('tab', { name: title })
}

describe('TabPreview', () => {
  it('shows a chat\'s title, employee, state, last activity and Todo on keyboard focus, and leaves focus on the tab', async () => {
    const tab = mount('s1', 'Nightly export')
    act(() => tab.focus())
    const card = await screen.findByTestId('tab-preview', undefined, { timeout: 2000 })
    expect(card.textContent).toContain('Nightly export')
    expect(card.textContent).toContain('Kavya Nair · running')
    expect(card.textContent).toContain('Last active3m ago')
    expect(card.textContent).toContain('PLT-214')
    expect(document.activeElement).toBe(tab)
    expect(tab.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
  })

  it('shows a Todo\'s id, title and status', async () => {
    const tab = mount(todoTabId('PLT-214'), 'PLT-214')
    act(() => tab.focus())
    const card = await screen.findByTestId('tab-preview', undefined, { timeout: 2000 })
    expect(card.textContent).toContain('Nightly export times out')
    expect(card.textContent).toContain('PLT-214 · In progress')
  })

  it('shows a file\'s path', async () => {
    const id = fileTabId({ path: 'src/export/stream.ts', sessionId: 's1' })
    const tab = mount(id, 'stream.ts', 'src/export/stream.ts')
    fireEvent.pointerEnter(tab, { pointerType: 'mouse' })
    const card = await screen.findByTestId('tab-preview', undefined, { timeout: 2000 })
    expect(card.textContent).toContain('src/export/stream.ts')
  })

  it('is not there at all where the pointer cannot hover', () => {
    setHover(false)
    const tab = mount('s1', 'Nightly export')
    act(() => tab.focus())
    expect(tab.getAttribute('aria-describedby')).toBeNull()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
