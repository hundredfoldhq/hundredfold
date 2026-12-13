import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useViewTabOpener } from '../use-layout-tab-openers'

const picture = { url: '/api/files/shot-1', name: 'tool-image.png' }

describe('the view tab opener', () => {
  it('asks the layout to open the file beside the chat that showed it, and reports what it did', () => {
    const openView = vi.fn(() => true)
    const { result } = renderHook(() => useViewTabOpener(openView, false))
    expect(result.current(picture, 'chat-1')).toBe(true)
    expect(openView).toHaveBeenCalledWith('chat-1', picture)
  })

  it('declines on a phone, which has no tab to open it in, so the viewer route takes it', () => {
    const openView = vi.fn(() => true)
    const { result } = renderHook(() => useViewTabOpener(openView, true))
    expect(result.current(picture, 'chat-1')).toBe(false)
    expect(openView).not.toHaveBeenCalled()
  })

  it('passes on a layout that cannot take it', () => {
    const { result } = renderHook(() => useViewTabOpener(() => false, false))
    expect(result.current(picture, null)).toBe(false)
  })
})
