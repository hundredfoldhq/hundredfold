import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, type ReactElement } from 'react'
import type { EnginesResponse } from '@/lib/api'
import { FallbackModeChip } from '../fallback-mode-chip'
import type { SessionFallbackView } from '../fallback-mode-model'
import { ModelSelectorRow, type SelectorValue } from '../model-selector-row'

/**
 * The model chooser on a phone is a sheet from the bottom edge, not a popover: a popover is placed against the page,
 * which the on-screen keyboard does not shrink, so its lower controls ended up off the screen. jsdom lays nothing
 * out, so these pin what keeps them on screen: the sheet, its height cap and its scrolling body.
 */

const apiMocks = vi.hoisted(() => ({ refreshEngines: vi.fn(), updateSession: vi.fn(), getSession: vi.fn(), getEngineLimits: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: apiMocks }))

const model = (id: string) => ({ id, label: id, supportsEffort: false, effortLevels: [] })
const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: { name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'claude-flag', models: [model('opus'), model('sonnet')] },
    codex: { name: 'codex', available: true, defaultModel: 'gpt-5.5', effortMechanism: 'codex-config', models: [model('gpt-5.5')] },
  },
}
vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return { ...actual, useModelRegistry: () => ({ data: REG, isLoading: false }) }
})

const wide = window.innerWidth
const setWidth = (width: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
const scrolled = vi.fn()

beforeAll(() => {
  const g = globalThis as unknown as { ResizeObserver?: unknown }
  if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  // A finger: the search field must not take focus on open.
  window.matchMedia = (query: string) => ({ matches: false, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }) as MediaQueryList
})
beforeEach(() => {
  setWidth(390)
  scrolled.mockReset()
  Element.prototype.scrollIntoView = scrolled
})
afterEach(() => setWidth(wide))

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const wrap = (ui: ReactElement) => render(<QueryClientProvider client={client()}>{ui}</QueryClientProvider>)

function Selector() {
  const [value, setValue] = useState<SelectorValue>({ engine: 'claude', model: 'opus' })
  return <ModelSelectorRow mode="new" value={value} onChange={setValue} />
}
const openSelector = async () => {
  fireEvent.click(screen.getByRole('button', { name: /model and effort/i }))
  return screen.findByRole('dialog', { name: 'Model and effort' })
}
const body = (sheet: HTMLElement) => sheet.querySelector<HTMLElement>('[data-picker-sheet-body]')!

describe('the model chooser on a phone', () => {
  it('opens as a bottom sheet held within the visible viewport, with every control in its scrolling body', async () => {
    wrap(<Selector />)
    const sheet = await openSelector()
    expect(sheet.getAttribute('data-placement')).toBe('sheet-bottom')
    expect(sheet.className).toContain('var(--visual-viewport-height')
    expect(sheet.className).toContain('safe-area-inset-bottom')
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
    expect(body(sheet).className).toContain('overflow-y-auto')
    expect(within(body(sheet)).getByRole('combobox', { name: 'Search models' })).toBeTruthy()
    expect(within(body(sheet)).getByRole('button', { name: /switch engine/i })).toBeTruthy()
  })

  it('leaves focus off the search field, so the keyboard does not come up by itself', async () => {
    wrap(<Selector />)
    const sheet = await openSelector()
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
    expect(document.activeElement).not.toBe(screen.getByRole('combobox', { name: 'Search models' }))
  })

  it('switches engine inside the sheet, and closes on picking a model', async () => {
    wrap(<Selector />)
    await openSelector()
    fireEvent.click(screen.getByRole('button', { name: /switch engine/i }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Engines' })).getByRole('button', { name: /codex/i }))
    fireEvent.click(screen.getByRole('option', { name: 'gpt-5.5' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('button', { name: /model and effort: codex/i })).toBeTruthy()
  })

  it('does not scroll back to the active model when the chooser renders again', async () => {
    const view = wrap(<ModelSelectorRow mode="new" value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />)
    await openSelector()
    const calls = scrolled.mock.calls.length
    view.rerender(<QueryClientProvider client={client()}><ModelSelectorRow mode="new" value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} contextTokens={5000} /></QueryClientProvider>)
    expect(scrolled.mock.calls.length).toBe(calls)
  })

  it('stays a popover on a wide window, scrolling within the room it is given', async () => {
    setWidth(1280)
    wrap(<Selector />)
    const dialog = await openSelector()
    expect(dialog.closest('[data-slot="popover-content"]')).not.toBeNull()
    expect(dialog.className).toContain('max-h-[inherit]')
    expect(dialog.className).toContain('overflow-y-auto')
  })
})

const fallbackView: SessionFallbackView = { mode: 'fallback', modeSource: 'session', target: null, targetSource: 'config', allowedEngines: ['claude', 'codex'] }
const openFallbackSheet = async () => {
  fireEvent.keyDown(screen.getByTestId('fallback-mode-chip'), { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: /choose fallback model/i }))
  return screen.findByRole('dialog', { name: 'Fallback model' })
}

describe('the fallback model chooser on a phone', () => {
  it('is the same sheet', async () => {
    wrap(<FallbackModeChip sessionId="s1" view={fallbackView} />)
    const sheet = await openFallbackSheet()
    expect(sheet.getAttribute('data-placement')).toBe('sheet-bottom')
    expect(within(body(sheet)).getByRole('button', { name: /switch engine/i })).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  // A modal sheet makes what is behind it inert, where a focus() does nothing, and a browser can run a zero timeout
  // before React has cleared that. jsdom has neither: a sheet still on the page stands for inert here, and zero
  // timeouts are run ahead of React, as the browser ran them.
  it('hands focus back to the chip after a pick, once the sheet no longer holds it inert', async () => {
    const focus = HTMLElement.prototype.focus
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options?: FocusOptions) {
      const sheet = document.querySelector('[data-picker-sheet-body]')?.closest('[role="dialog"]')
      if (sheet && !sheet.contains(this)) return
      focus.call(this, options)
    })
    // The save answers in a later task, as a request does.
    const later = window.setTimeout.bind(window)
    apiMocks.updateSession.mockImplementation(() => new Promise((resolve) => later(() => resolve({}), 20)))
    wrap(<FallbackModeChip sessionId="s1" view={fallbackView} />)
    await openFallbackSheet()
    const timer = vi.spyOn(window, 'setTimeout').mockImplementation(((run: () => void, delay?: number) => {
      if (delay) return later(run, delay)
      queueMicrotask(run)
      return 0
    }) as typeof window.setTimeout)
    fireEvent.click(screen.getByRole('option', { name: 'sonnet' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('fallback-mode-chip')))
    spy.mockRestore()
    timer.mockRestore()
  })
})
