import { afterEach, describe, expect, it } from 'vitest'
import { fakeWindow, installBridge, removeBridge } from '@/components/shell/window-chrome/__tests__/bridge'
import { pageTransitions } from '../page-transitions'

describe('page transitions', () => {
  afterEach(removeBridge)

  it('run everywhere but the Linux desktop app, which one would crash', () => {
    removeBridge()
    expect(pageTransitions()).toBe(true)
    for (const platform of ['macos', 'windows', 'ios', 'android'] as const) {
      installBridge(platform, fakeWindow().controls)
      expect(pageTransitions(), platform).toBe(true)
    }
    installBridge('linux', fakeWindow().controls)
    expect(pageTransitions()).toBe(false)
  })
})
