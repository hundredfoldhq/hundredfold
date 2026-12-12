import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useImageTabOpener } from '../use-layout-tab-openers'

const picture = { url: '/api/files/shot-1', name: 'tool-image.png' }

describe('the picture tab opener', () => {
  it('asks the layout to open the picture beside the chat that showed it, and reports what it did', () => {
    const openImage = vi.fn(() => true)
    const { result } = renderHook(() => useImageTabOpener(openImage, false))
    expect(result.current(picture, 'chat-1')).toBe(true)
    expect(openImage).toHaveBeenCalledWith('chat-1', picture)
  })

  it('declines on a phone, which has no tab to open it in, so the picture falls back to its link', () => {
    const openImage = vi.fn(() => true)
    const { result } = renderHook(() => useImageTabOpener(openImage, true))
    expect(result.current(picture, 'chat-1')).toBe(false)
    expect(openImage).not.toHaveBeenCalled()
  })

  it('passes on a layout that cannot take it', () => {
    const { result } = renderHook(() => useImageTabOpener(() => false, false))
    expect(result.current(picture, null)).toBe(false)
  })
})
