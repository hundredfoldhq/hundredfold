import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { chatTabsMock, gateway, listLoadGate, listReport, renderDataRoute, sessionIds } from './multi-pane-page-harness'
import { chatPanes, railLink, settled, setViewport, storedGroups, todosPanes } from './todos-tab-page-support'

vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

const address = () => screen.getByTestId('route-location').textContent
const bottomBar = (name: string) => within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('link', { name })
const boardInFront = () => document.querySelector('[data-phone-tab="todos:"]') !== null
const openTabs = () => storedGroups().flatMap((group) => group.tabs)
const reportList = () => listLoadGate.held.splice(0).forEach((report) => report())

/** The page on the bare chat route, its chat list not yet reported: what a fresh launch shows while the list loads. */
async function launch() {
  renderDataRoute('/')
  await waitFor(() => expect(listLoadGate.held).toHaveLength(1))
  await settled()
}

/**
 * The page opens the newest chat by itself once the chat list loads. A reader who has pressed Todos by then has chosen
 * where to be: the pick neither lays that chat over the board nor cancels the press still on its way there.
 */
describe('Todos pressed while the chat list is still loading', () => {
  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    localStorage.clear()
    gateway.listeners.clear()
    chatTabsMock.tabs = []
    listLoadGate.hold = true
    listLoadGate.held = []
    listReport.current = null
    return () => { listLoadGate.hold = false; listLoadGate.held = [] }
  })

  describe('on a phone', () => {
    beforeEach(() => setViewport(390, 844))

    it('keeps the board in front when the list loads after it opened', async () => {
      await launch()
      fireEvent.click(bottomBar('Todos'))
      await waitFor(() => expect(boardInFront()).toBe(true))

      act(reportList)
      await settled()
      // The list reports again whenever a chat in it changes, such as one that is streaming.
      act(() => listReport.current?.())
      await settled()

      expect(boardInFront()).toBe(true)
      expect(address()).toBe('/todos')
      expect(openTabs()).toEqual(['todos:'])
    })

    it('opens the board when the list loads before the press has landed', async () => {
      await launch()
      act(() => { fireEvent.click(bottomBar('Todos')); reportList() })

      await waitFor(() => expect(boardInFront()).toBe(true))
      await settled()
      expect(boardInFront()).toBe(true)
      expect(address()).toBe('/todos')
    })

    it('lets the bottom bar\'s More through the same way', async () => {
      await launch()
      act(() => { fireEvent.click(bottomBar('More')); reportList() })

      await waitFor(() => expect(address()).toBe('/more'))
      await settled()
      expect(address()).toBe('/more')
    })

    it('still settles on the newest chat behind the list when nothing was pressed', async () => {
      await launch()
      act(reportList)

      await waitFor(() => expect(address()).toBe('/?session=a'))
    })
  })

  it('keeps the board alone in front on a desktop', async () => {
    setViewport(1440, 900)
    // Only the phone's list holds its report: the desktop's is made by hand below.
    renderDataRoute('/')
    await waitFor(() => expect(railLink('Todos')).toBeTruthy())
    await waitFor(() => expect(listReport.current).not.toBeNull())
    act(() => { fireEvent.click(railLink('Todos')); listReport.current?.() })
    await waitFor(() => expect(address()).toBe('/todos'))
    act(() => listReport.current?.())
    await settled()

    expect(todosPanes()).toHaveLength(1)
    expect(chatPanes()).toEqual([])
    expect(address()).toBe('/todos')
  })
})
