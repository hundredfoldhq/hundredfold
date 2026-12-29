import { vi, type Mock } from 'vitest'
import type { HundredfoldNativeBridge, NativeWindowControls, NativeWindowState } from '@/platform/native-bridge'
import { resetWindowChromeForTests } from '../window-chrome'

type Platform = NonNullable<HundredfoldNativeBridge['platform']>

interface FakeWindow {
  controls: NativeWindowControls & { [K in Exclude<keyof NativeWindowControls, 'roundedCorners'>]: Mock<NativeWindowControls[K]> }
  unlisten: Mock<() => void>
  resizeTo(next: NativeWindowState): void
}

/** A window the shell reports on, whose state a test moves by hand and announces like a resize event. */
export function fakeWindow(initial: NativeWindowState = { maximized: false, fullscreen: false }): FakeWindow {
  let state = initial
  let onChange: (() => void) | undefined
  const unlisten = vi.fn()
  const controls = {
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    state: vi.fn(async () => state),
    onState: vi.fn(async (callback: () => void) => { onChange = callback; return unlisten }),
  }
  return {
    controls,
    unlisten,
    /** The OS changed the window: the shell then calls back, and the page reads the state again. */
    resizeTo(next: NativeWindowState) { state = next; onChange?.() },
  }
}

/** Installs a bridge as the shell would for one OS, with the window controls unless asked not to. */
export function installBridge(platform: Platform | undefined, controls?: NativeWindowControls): void {
  resetWindowChromeForTests()
  const bridge: Partial<HundredfoldNativeBridge> = { runtime: 'tauri', ...(platform ? { platform } : {}), ...(controls ? { windowControls: controls } : {}) }
  Object.defineProperty(window, '__HUNDREDFOLD_NATIVE__', { configurable: true, writable: true, value: bridge })
}

export function removeBridge(): void {
  resetWindowChromeForTests()
  delete window.__HUNDREDFOLD_NATIVE__
}
