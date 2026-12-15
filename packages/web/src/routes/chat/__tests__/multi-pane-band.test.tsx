import "@/test/preload-menus"
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { waitFor } from '@testing-library/react'
import { installVirtualLayout, type VirtualLayout } from '@/test/virtual-layout'
import { WORKING_SET_STORAGE_KEY } from '../working-set'
import { gateway, pane, renderRoute, sessionIds, openChatBeside } from './multi-pane-page-harness'

describe('the routed chat band', () => {
  let pickerLayout: VirtualLayout | null = null

  beforeEach(() => {
    sessionIds.splice(0, sessionIds.length, 'a', 'b')
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 900 })
    localStorage.clear()
    gateway.listeners.clear()
    localStorage.setItem(WORKING_SET_STORAGE_KEY, JSON.stringify({
      version: 1,
      sessionIds: ['a'],
      focusedId: 'a',
      focusHistory: ['a'],
    }))
    pickerLayout = installVirtualLayout(44, 360, {
      scroller: '[data-testid="session-picker-scroll"]',
      row: '[data-session-picker-row]',
      rowId: 'data-session-picker-row',
    })
  })

  afterEach(() => {
    pickerLayout?.release()
    pickerLayout = null
  })

  it('draws every desktop pane the same, one or two, with no floating resident', async () => {
    renderRoute()
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    const thread = document.querySelector('.chat-pills-layout')!
    const mobileNav = thread.querySelector('[data-chat-mobile-header]')
    const bar = () => [...thread.querySelectorAll('[data-chat-pane-session] [data-testid="chat-pane-title-bar"]')].length
    // A lone chat's pane carries its own strip and title bar, as it does beside another pane.
    expect(thread.querySelectorAll('[data-testid="pane-tab-strip"]')).toHaveLength(1)
    expect(bar()).toBe(1)
    expect(thread.querySelector('[data-chat-desktop-title]')).toBeNull()
    expect(thread.querySelector('[data-chat-desktop-actions]')).toBeNull()
    expect(thread.querySelector('[data-chat-top-scrim]')).toBeNull()
    expect(mobileNav).toBeTruthy()
    const lone = thread.querySelector('[data-testid="chat-pane-title-bar"]')!.className

    await openChatBeside()

    await waitFor(() => expect(document.querySelectorAll('[data-chat-grid-pane]')).toHaveLength(2))
    expect(thread.querySelector('[data-testid="chat-pane-title-bar"]')!.className).toBe(lone)
    expect(thread.querySelector('[data-chat-desktop-title]')).toBeNull()
    expect(thread.querySelector('[data-chat-desktop-actions]')).toBeNull()
    expect(thread.querySelector('[data-chat-top-scrim]')).toBeNull()
    expect(thread.querySelector('[data-chat-mobile-header]')).toBe(mobileNav)
  })

  it('asks a CLI or terminal view to clear the floating header only while that header is drawn (JIN-2)', async () => {
    renderRoute()
    await waitFor(() => expect(pane('a').textContent).toContain('transcript-a'))
    const thread = document.querySelector<HTMLElement>('.chat-pills-layout')!
    // A desktop pane's title bar is in flow from the first pane on: no pills, no scrim, so nothing to clear.
    expect(thread.querySelector('[data-chat-top-scrim]')).toBeNull()
    expect(thread.hasAttribute('data-floating-header')).toBe(false)

    await openChatBeside()

    // Two panes: the same, each pane's own title bar is in flow.
    await waitFor(() => expect(document.querySelectorAll('[data-chat-grid-pane]')).toHaveLength(2))
    expect(thread.querySelector('[data-chat-top-scrim]')).toBeNull()
    expect(thread.hasAttribute('data-floating-header')).toBe(false)
  })
})
