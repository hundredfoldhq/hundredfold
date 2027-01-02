import "@/test/preload-menus"
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { chatTabsMock, gateway, listReport, renderDataRoute, sessionIds } from './multi-pane-page-harness'
import { chatPanes, railLink, settled, setViewport, todosPanes } from './todos-tab-page-support'

vi.mock('@/routes/todos/board/todos-tab-view', () => ({ default: () => <div data-testid="todos-board-stub" /> }))

const address = () => screen.getByTestId('route-location').textContent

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
    listReport.current = null
  })

  it('keeps the board alone in front on a desktop', async () => {
    setViewport(1440, 900)
    // The list's report is made by hand below.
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
