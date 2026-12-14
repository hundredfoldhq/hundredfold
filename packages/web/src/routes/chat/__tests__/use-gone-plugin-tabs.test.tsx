import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSplitLayout, openDocTab } from '../layout/split-layout'

const plugins = vi.hoisted(() => ({ settled: false, listeners: new Set<() => void>() }))
vi.mock('@/plugins/disk-plugins', () => ({
  diskPluginsSettled: () => plugins.settled,
  subscribeDiskPluginsSettled: (listener: () => void) => { plugins.listeners.add(listener); return () => plugins.listeners.delete(listener) },
}))
vi.mock('@/contrib/use-contributions', () => ({ useContributions: () => [] }))

const { useDropGonePluginTabs } = await import('../use-gone-plugin-tabs')

describe('a plugin page whose plugin is gone', () => {
  beforeEach(() => {
    plugins.settled = false
    plugins.listeners.clear()
  })

  it('keeps its tab until the plugins have loaded, then drops it', () => {
    const layout = openDocTab(createSplitLayout(['a'], 'a'), 'a', 'app:contrib:gone.page')
    const close = vi.fn()
    renderHook(() => useDropGonePluginTabs(layout, close))
    expect(close).not.toHaveBeenCalled()

    act(() => {
      plugins.settled = true
      for (const listener of plugins.listeners) listener()
    })
    expect(close).toHaveBeenCalledWith('app:contrib:gone.page')
    expect(close).toHaveBeenCalledTimes(1)
  })
})
