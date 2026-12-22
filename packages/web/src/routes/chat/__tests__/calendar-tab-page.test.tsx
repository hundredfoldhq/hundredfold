import "@/test/preload-menus"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRegisterCommands } from '@/lib/commands'
import { CalendarView } from '@/routes/calendar/chunks'
import { apiMocks, chatTabsMock, gateway, renderRoute, seededChatTabs, sessionIds, testNavigate } from './multi-pane-page-harness'
import { chatPanes, composerPanes, seedLayout, settled, setViewport, storedGroups } from './todos-tab-page-support'

// The calendar's tab on the chat page: one tab, opened by its address, by View all and by the `?open=` link.

vi.mock('@/lib/calendar-api', async (importOriginal) => (await import('@/routes/calendar/__tests__/fixtures')).calendarApiStub(importOriginal))

const features = (calendarEnabled: boolean) => ({ notesEnabled: false, calendarEnabled, staleChat: { enabled: false, tokenThreshold: 300000, staleAfterMinutes: 60 } })
const location = () => screen.getByTestId('route-location').textContent
const calendarViews = () => document.querySelectorAll('[data-testid="pane-calendar-view"]')
const calendarTabs = () => storedGroups().flatMap((group) => group.tabs).filter((tab) => tab === 'calendar:')
const rail = (name: string) => within(document.querySelector<HTMLElement>('nav[aria-label="Primary"]')!).getByLabelText(name)
const viewAll = () => screen.getByRole('link', { name: 'View all: open the Calendar tab' })

describe('the calendar tab on the chat page', () => {
  // The view is a chunk of its own. Fetched by the first test that opens it, its transform on a loaded host can outlast that test's wait.
  beforeAll(() => CalendarView.preload(), 60_000)
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b', 'c', 'd')
    localStorage.clear()
    gateway.listeners.clear()
    apiMocks.createSession.mockClear()
    apiMocks.getFeatures.mockImplementation(async () => features(true))
    chatTabsMock.tabs = seededChatTabs()
    setViewport(1440, 900)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('opens at /calendar, over the chat of the focused pane', async () => {
    seedLayout([{ tabs: ['a'] }, { tabs: ['b'] }])
    renderRoute('/calendar')

    await waitFor(() => expect(storedGroups().map((group) => group.tabs)).toEqual([['a', 'calendar:'], ['b']]))
    expect(location()).toBe('/calendar')
    expect(await screen.findByTestId('time-grid')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: /\d{4}$/ })).toBeTruthy()
  })

  it('opens as a pane of its own on an empty layout from the ?open= link, with no composer beside it', async () => {
    renderRoute('/?open=calendar')

    await waitFor(() => expect(calendarViews()).toHaveLength(1))
    await waitFor(() => expect(location()).toBe('/calendar'))
    await settled()
    expect(storedGroups().map((group) => group.tabs)).toEqual([['calendar:']])
    expect(chatPanes()).toEqual([])
    expect(composerPanes()).toHaveLength(0)
  })

  it('is one tab however it is opened: View all shows it, and /calendar shows it again', async () => {
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/?session=a')
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    fireEvent.click(await within(document.querySelector<HTMLElement>('nav[aria-label="Primary"]')!).findByLabelText('Calendar'))
    // The section opens nothing by itself.
    expect(calendarTabs()).toHaveLength(0)

    fireEvent.click(viewAll())
    await waitFor(() => expect(calendarTabs()).toHaveLength(1))
    expect(location()).toBe('/calendar')

    act(() => { void testNavigate.current!('/?session=a') })
    await waitFor(() => expect(location()).toBe('/?session=a'))
    fireEvent.click(viewAll())
    await waitFor(() => expect(location()).toBe('/calendar'))
    act(() => { void testNavigate.current!('/?session=a') })
    act(() => { void testNavigate.current!('/calendar') })
    await waitFor(() => expect(location()).toBe('/calendar'))
    await settled()
    expect(calendarTabs()).toHaveLength(1)
    expect(await screen.findAllByTestId('time-grid')).not.toHaveLength(0)
  })

  it('stays open, under its title, through a switch of section and another tab in front', async () => {
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/calendar')
    await waitFor(() => expect(calendarTabs()).toHaveLength(1))
    fireEvent.click(await within(document.querySelector<HTMLElement>('nav[aria-label="Primary"]')!).findByLabelText('Calendar'))
    fireEvent.click(rail('Consoles'))
    fireEvent.click(rail('Chat'))
    await settled()
    expect(calendarTabs()).toHaveLength(1)

    fireEvent.click(document.querySelector<HTMLElement>('[data-pane-tab-id="a"]')!)
    await waitFor(() => expect(location()).toBe('/?session=a'))
    const tab = document.querySelector<HTMLElement>('[data-pane-tab-id="calendar:"]')!
    const title = tab.querySelector<HTMLElement>('[data-pane-tab-title]')!
    // A page's tab folds to its glyph when another is in front; the calendar's keeps its name.
    expect(title.textContent).toBe('Calendar')
    expect(title.getAttribute('data-app-collapsed')).toBeNull()
  })

  it('says the calendar is off where the instance has it off', async () => {
    apiMocks.getFeatures.mockImplementation(async () => features(false))
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/calendar')

    expect(await screen.findByText('Calendar is off')).toBeTruthy()
  })

  /** A phone: the calendar asks the media query, as the board does; jsdom has none to answer it. */
  const onPhone = () => {
    setViewport(390, 844)
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 700px)', media, addEventListener: () => {}, removeEventListener: () => {} }))
  }
  const strip = () => [...document.querySelectorAll<HTMLElement>('[data-mobile-session-tab]')]
  const stripTab = (id: string) => strip().find((tab) => tab.dataset.mobileSessionTab === id)!
  /** The page's own bar on a phone: the way back, the title, New chat and More. */
  const pageBar = () => document.querySelector<HTMLElement>('[data-chat-mobile-header] [aria-label="Back to chats"]')
  const menuItem = async (name: string) => {
    await userEvent.click(await screen.findByRole('button', { name: 'View: Day' }))
    return screen.findByRole('menuitem', { name })
  }

  it('is the phone\'s calendar at /calendar, over the bottom bar', async () => {
    onPhone()
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/calendar')

    await waitFor(() => expect(document.querySelector('[data-phone-tab="calendar:"]')).not.toBeNull())
    // The phone's day is the grid, whose hours scroll in an area of their own.
    expect(await screen.findByTestId('hours-scroll')).toBeTruthy()
    const bar = screen.getByRole('navigation', { name: 'Primary' })
    await waitFor(() => expect(within(bar).getByRole('link', { name: 'Calendar' }).getAttribute('aria-current')).toBe('page'))
  })

  it('keeps the strip of tabs over the phone\'s calendar and not the page\'s bar, which another tab has', async () => {
    onPhone()
    seedLayout([{ tabs: ['a', 'calendar:'], activeTab: 'calendar:' }])
    renderRoute('/calendar')
    await screen.findByTestId('hours-scroll')
    await waitFor(() => expect(strip().map((tab) => tab.dataset.mobileSessionTab)).toEqual(['a', 'calendar:']))
    expect(pageBar()).toBeNull()
    expect(screen.getByTestId('calendar-page').dataset.tabs).toBe('')

    fireEvent.click(stripTab('a'))
    await waitFor(() => expect(location()).toBe('/?session=a'))
    expect(pageBar()).not.toBeNull()
    fireEvent.click(stripTab('calendar:'))
    await waitFor(() => expect(location()).toBe('/calendar'))
    expect(pageBar()).toBeNull()
  })

  it('draws neither over the phone\'s calendar when it is the only tab', async () => {
    onPhone()
    seedLayout([{ tabs: ['calendar:'] }])
    renderRoute('/calendar')
    await screen.findByTestId('hours-scroll')
    await settled()
    expect(document.querySelector('[data-chat-mobile-header]')).toBeNull()
    expect(screen.getByTestId('calendar-page').dataset.tabs).toBeUndefined()
  })

  it('goes back from the phone\'s calendar to what was in front before it', async () => {
    onPhone()
    seedLayout([{ tabs: ['a'] }])
    renderRoute('/?session=a')
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    act(() => { void testNavigate.current!('/calendar') })
    await screen.findByTestId('hours-scroll')

    act(() => { void testNavigate.current!(-1) })
    await waitFor(() => expect(chatPanes()).toEqual(['a']))
    expect(location()).toBe('/?session=a')
    expect(pageBar()).not.toBeNull()
  })

  it('offers on the phone\'s calendar what the page\'s bar does: a new chat, and the search', async () => {
    onPhone()
    const searched = vi.fn()
    function Shell() {
      useRegisterCommands({ 'quick-open': { run: searched } })
      return null
    }
    seedLayout([{ tabs: ['a', 'calendar:'], activeTab: 'calendar:' }])
    renderRoute('/calendar')
    await screen.findByTestId('hours-scroll')
    render(<Shell />)
    await userEvent.click(await menuItem('Search…'))
    expect(searched).toHaveBeenCalledOnce()

    await userEvent.click(await menuItem('New chat'))
    await waitFor(() => expect(composerPanes()).toHaveLength(1))
    expect(pageBar()).not.toBeNull()
  })
})
