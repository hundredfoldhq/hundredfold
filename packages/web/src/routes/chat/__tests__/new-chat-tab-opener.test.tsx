import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useNewChatTabOpener } from '../use-layout-tab-openers'

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Mobile Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15'
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36'

// A composer that takes focus raises a phone's on-screen keyboard, which covers the new chat's agent picker.
describe('useNewChatTabOpener', () => {
  let composer: HTMLTextAreaElement
  const width = window.innerWidth

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 0 })
    document.body.innerHTML = '<div data-chat-pane-active="true"><textarea data-chat-textarea></textarea></div>'
    composer = document.querySelector('textarea')!
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    window.innerWidth = width
  })

  function openAt(innerWidth: number, userAgent: string, employee: string | null = null) {
    window.innerWidth = innerWidth
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
    const { result } = renderHook(() => useNewChatTabOpener(() => true))
    expect(result.current(employee)).toBe(true)
  }

  it.each([['Android', ANDROID], ['iPhone', IPHONE]])('leaves the composer unfocused on an %s phone', (_, phone) => {
    openAt(390, phone)
    expect(document.activeElement).not.toBe(composer)
  })

  it('focuses the composer on a phone when the agent is already named', () => {
    openAt(390, ANDROID, 'head-chef')
    expect(document.activeElement).toBe(composer)
  })

  it('focuses the composer in a narrow desktop window', () => {
    openAt(390, DESKTOP)
    expect(document.activeElement).toBe(composer)
  })

  it('focuses the composer on a wide window', () => {
    openAt(1440, DESKTOP)
    expect(document.activeElement).toBe(composer)
  })
})
