import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'
import { useOpenGatewayFile, ViewTabOpenContext, type OpenGatewayFile, type OpenGesture, type OpenViewTab } from '../file-open-context'
import { FileLinkSessionContext } from '../file-link-session-context'

const shot = { url: '/api/files/shot-1', name: 'shot.png' }

function click(over: Partial<Omit<OpenGesture, 'preventDefault'>> = {}) {
  return { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0, preventDefault: vi.fn(), ...over }
}

function mount(layout: OpenViewTab | null, session: string | null = 'chat-1') {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={['/todos/TSK-1']}>
      <FileLinkSessionContext.Provider value={session}>
        <ViewTabOpenContext.Provider value={layout}>{children}</ViewTabOpenContext.Provider>
      </FileLinkSessionContext.Provider>
    </MemoryRouter>
  )
  return renderHook(() => ({ open: useOpenGatewayFile(), location: useLocation() }), { wrapper })
}

/** Runs the opener inside act, so the router's navigation has landed when the result is read. */
function opened(result: { current: { open: OpenGatewayFile } }, event?: OpenGesture): boolean {
  let value = false
  act(() => { value = result.current.open(shot, event) })
  return value
}

function setStandalone(on: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: on && query.includes('standalone'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

describe('the gateway file opener', () => {
  it('on desktop in the chat layout opens a tab beside the chat that showed it, and stops the link', () => {
    setStandalone(false)
    const layout = vi.fn<OpenViewTab>(() => true)
    const { result } = mount(layout)
    const event = click()
    expect(opened(result, event)).toBe(true)
    expect(layout).toHaveBeenCalledWith(shot, 'chat-1')
    expect(event.preventDefault).toHaveBeenCalled()
    expect(result.current.location.pathname).toBe('/todos/TSK-1')
  })

  it('pushes the full-screen viewer route, marked as entered from the app, when the layout has no tab for it (a phone, no chat)', () => {
    setStandalone(false)
    const layout = vi.fn<OpenViewTab>(() => false)
    const { result } = mount(layout)
    const event = click()
    expect(opened(result, event)).toBe(true)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(result.current.location.pathname).toBe('/view')
    expect(new URLSearchParams(result.current.location.search).get('src')).toBe('/api/files/shot-1')
    expect(new URLSearchParams(result.current.location.search).get('name')).toBe('shot.png')
    expect(result.current.location.state).toEqual({ inAppView: true })
  })

  it('pushes the viewer route on a page outside the chat layout, where there is no layout opener at all', () => {
    setStandalone(false)
    const { result } = mount(null)
    expect(opened(result, click())).toBe(true)
    expect(result.current.location.pathname).toBe('/view')
  })

  it('leaves a modified or middle click on a desktop browser to the link, which opens a browser tab', () => {
    setStandalone(false)
    const layout = vi.fn<OpenViewTab>(() => true)
    const { result } = mount(layout)
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const event = click(modifier)
      expect(opened(result, event)).toBe(false)
      expect(event.preventDefault).not.toHaveBeenCalled()
    }
    expect(layout).not.toHaveBeenCalled()
    expect(result.current.location.pathname).toBe('/todos/TSK-1')
  })

  it('never returns false in an installed app, which has no browser tab to give: a modified click opens it in the app', () => {
    setStandalone(true)
    const { result } = mount(null)
    expect(opened(result, click({ metaKey: true }))).toBe(true)
    expect(result.current.location.pathname).toBe('/view')
  })

  it('never returns false in the native shell either', () => {
    setStandalone(false)
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const layout = vi.fn<OpenViewTab>(() => true)
    const { result } = mount(layout)
    expect(opened(result, click({ button: 1 }))).toBe(true)
    expect(layout).toHaveBeenCalled()
  })

  it('opens without a click too (a programmatic open): there is nothing to stop', () => {
    setStandalone(false)
    const { result } = mount(null)
    expect(opened(result)).toBe(true)
    expect(result.current.location.pathname).toBe('/view')
  })

  it('hands the click back to the link where there is no router to push a route into', () => {
    setStandalone(false)
    const { result } = renderHook(() => useOpenGatewayFile())
    const event = click()
    expect(result.current(shot, event)).toBe(false)
    expect(event.preventDefault).not.toHaveBeenCalled()
  })
})
