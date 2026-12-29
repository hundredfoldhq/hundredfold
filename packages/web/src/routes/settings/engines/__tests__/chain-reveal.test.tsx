import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import '@/test/preload-menus'
import { EnginesSection } from '../entry'

/* `/settings/engines?chain=<name>`: the chat inspector's "Edit chain" opens Settings at that chain's card. */

const chains = vi.hoisted(() => ({ current: undefined as unknown }))
vi.mock('@/hooks/use-fallback-chains', async (importActual) => ({
  ...(await importActual<typeof import('@/hooks/use-fallback-chains')>()),
  useFallbackChains: () => ({ data: chains.current, isError: false }),
}))
const engine = (name: string) => ({ name, available: true, defaultModel: 'm', effortMechanism: 'none', models: [{ id: 'm', label: 'm', supportsEffort: false, effortLevels: [] }] })
vi.mock('@/hooks/use-model-registry', async (importActual) => ({
  ...(await importActual<typeof import('@/hooks/use-model-registry')>()),
  useModelRegistry: () => ({ data: { default: 'claude', engines: { claude: engine('claude'), opencode: engine('opencode') } } }),
}))

function Address() {
  const { pathname, search } = useLocation()
  return <output data-testid="address">{pathname + search}</output>
}
const ENGINES = { claude: { accounts: { opencode: { configDir: '/o' } } } }
const page = (address: string) => (
  <MemoryRouter initialEntries={[address]}><EnginesSection engines={ENGINES as never} sessions={undefined} onChange={() => {}} /><Address /></MemoryRouter>
)

// jsdom has no layout, so no scrollIntoView.
const scrolled = vi.fn()
beforeEach(() => { scrolled.mockReset(); Element.prototype.scrollIntoView = scrolled; chains.current = { profiles: [], subjects: [] } })

describe('a chain an address names', () => {
  it.each([
    ['an engine', 'opencode', '[data-engine-card="opencode"]'],
    ['an account, though an engine has the same name', 'claude%3Aopencode', '[data-account-card="opencode"]'],
  ])('has focus on its card, and is spent: %s', async (_what, chain, card) => {
    const { container } = render(page(`/settings/engines?chain=${chain}`))
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector(card)))
    expect(scrolled.mock.contexts).toEqual([document.activeElement])
    expect(screen.getByTestId('address').textContent).toBe('/settings/engines')
  })

  it('waits for the gateway to say how the chains run, which moves the cards', async () => {
    chains.current = undefined
    const { container, rerender } = render(page('/settings/engines?chain=opencode'))
    expect(document.activeElement).toBe(document.body)
    chains.current = { profiles: [], subjects: [] }
    rerender(page('/settings/engines?chain=opencode'))
    await waitFor(() => expect(document.activeElement).toBe(container.querySelector('[data-engine-card="opencode"]')))
  })

  it('leaves the page alone for a chain there is none of', async () => {
    render(page('/settings/engines?chain=gone'))
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/settings/engines'))
    expect(document.activeElement).toBe(document.body)
  })
})
