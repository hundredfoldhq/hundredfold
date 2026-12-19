import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@/test/preload-dialogs'
import '@/test/preload-menus'
import { ChatInput } from '../chat-input'
import type { ScheduleSurfacesModule } from '../schedule-surfaces-load'

/* The calendar and picker behind Schedule message are their own chunk. Until it is in hand nothing of the popover or the sheet
 * is drawn: the first open shows the whole picker at once, never an empty shell with the picker arriving after it. */

const loader = vi.hoisted(() => ({
  state: { module: null as unknown, pending: [] as Array<{ resolve: (m: unknown) => void; reject: (e: Error) => void }> },
  preload: vi.fn(),
}))
vi.mock('../schedule-surfaces-load', () => {
  loader.preload.mockImplementation(() => new Promise((resolve, reject) => {
    loader.state.pending.push({ resolve: (m) => { loader.state.module = m; resolve(m) }, reject })
  }))
  return {
    preloadScheduleSurfaces: loader.preload,
    preloadScheduleSurfacesQuietly: () => { void loader.preload().catch(() => {}) },
    loadedScheduleSurfaces: () => loader.state.module,
  }
})
vi.mock('@/hooks/use-employees', () => { const data = { employees: [] }; return { useOrg: () => ({ data }) } })
vi.mock('@/hooks/use-skills', () => { const data: never[] = []; const refetch = vi.fn(); return { useSkills: () => ({ data, refetch }) } })

const base = { disabled: false, loading: false, onNewSession: vi.fn(), onStatusRequest: vi.fn(), sessionId: 's1', onSend: vi.fn(), onSchedule: vi.fn().mockResolvedValue(undefined) }

function setPointer(kind: 'coarse' | 'fine') {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: kind === 'coarse' && query === '(pointer: coarse)',
    media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }))
}
const composer = () => document.querySelector('textarea[data-chat-textarea]') as HTMLTextAreaElement
const draft = (text: string) => fireEvent.change(composer(), { target: { value: text } })
const chunkArrives = async () => {
  const actual = (await vi.importActual('../schedule-surfaces')) as ScheduleSurfacesModule
  await act(async () => { loader.state.pending.splice(0).forEach((p) => p.resolve(actual)) })
}

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); Element.prototype.scrollIntoView = vi.fn()
  loader.state.module = null; loader.state.pending = []; loader.preload.mockClear()
  setPointer('fine')
})
afterEach(() => { vi.unstubAllGlobals() })

describe('Schedule message before its chunk has loaded', () => {
  it('draws no popover, empty or otherwise, until the picker is ready, then draws it whole', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await act(async () => {})
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull()
    await chunkArrives()
    const popover = await screen.findByTestId('schedule-popover')
    // The first frame the popover exists in already holds the picker.
    expect(popover.textContent).toContain('Schedule message')
    expect(screen.getByTestId('schedule-preset-tomorrow')).toBeTruthy()
  })

  it('draws no sheet until the picker is ready, then draws it whole (touch)', async () => {
    setPointer('coarse')
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-clock'))
    await act(async () => {})
    expect(screen.queryByTestId('schedule-sheet')).toBeNull()
    await chunkArrives()
    expect(await screen.findByTestId('schedule-sheet')).toBeTruthy()
    expect(screen.getByTestId('schedule-preset-tomorrow')).toBeTruthy()
  })

  it('opens at once when the chunk was fetched ahead, by the chevron\'s hover or the idle moment', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.pointerEnter(screen.getByTestId('schedule-chevron'))
    expect(loader.preload).toHaveBeenCalled()
    await chunkArrives()
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    const popover = await screen.findByTestId('schedule-popover')
    expect(popover.querySelector('[data-testid="schedule-preset-tomorrow"]')).toBeTruthy()
  })

  it('shows nothing when the draft goes away or the press is withdrawn before the chunk lands', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    draft('')
    await chunkArrives()
    await act(async () => {})
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
  })

  it('a press elsewhere withdraws a waiting request, so it does not open over wherever the person has gone', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    fireEvent.pointerDown(document.body)
    await chunkArrives()
    await act(async () => {})
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
  })

  it('Escape withdraws a waiting request and does not pull focus to the chevron', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    composer().focus()
    fireEvent.keyDown(composer(), { key: 'Escape' })
    await act(async () => { await Promise.resolve() })
    expect(document.activeElement).toBe(composer())
    await chunkArrives()
    await act(async () => {})
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
  })

  it('a second press on the chevron while waiting does not withdraw the request', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    const chevron = screen.getByTestId('schedule-chevron')
    fireEvent.click(chevron)
    fireEvent.pointerDown(chevron)
    fireEvent.click(chevron)
    await chunkArrives()
    expect(await screen.findByTestId('schedule-popover')).toBeTruthy()
  })

  it('the touch clock reads as not expanded while its sheet is still loading', async () => {
    setPointer('coarse')
    render(<ChatInput {...base} />)
    draft('later')
    const clock = screen.getByTestId('schedule-clock')
    fireEvent.click(clock)
    await act(async () => {})
    expect(clock.getAttribute('aria-expanded')).toBe('false')
    await chunkArrives()
    await screen.findByTestId('schedule-sheet')
    expect(clock.getAttribute('aria-expanded')).toBe('true')
  })

  it('drops the request when the chunk cannot be fetched, and the next press asks again', async () => {
    render(<ChatInput {...base} />)
    draft('later')
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await act(async () => { loader.state.pending.splice(0).forEach((p) => p.reject(new Error('offline'))) })
    expect(screen.queryByTestId('schedule-popover')).toBeNull()
    const callsBefore = loader.preload.mock.calls.length
    fireEvent.click(screen.getByTestId('schedule-chevron'))
    await waitFor(() => expect(loader.preload.mock.calls.length).toBeGreaterThan(callsBefore))
    await chunkArrives()
    expect(await screen.findByTestId('schedule-popover')).toBeTruthy()
  })
})
