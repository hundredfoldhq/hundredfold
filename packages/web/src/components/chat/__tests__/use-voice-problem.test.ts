import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', () => ({ api: {} }))

import { browserVoiceProblem } from '../use-voice'

afterEach(() => {
  Reflect.deleteProperty(window, '__HUNDREDFOLD_NATIVE__')
  vi.unstubAllGlobals()
})

describe('browserVoiceProblem without a microphone API', () => {
  it('tells a browser to use HTTPS', () => {
    expect(browserVoiceProblem()).toContain('secure (HTTPS) connection')
  })

  it('tells the desktop app that its system web view is the one that cannot capture audio', () => {
    Object.defineProperty(window, '__HUNDREDFOLD_NATIVE__', { configurable: true, value: { runtime: 'tauri', platform: 'linux' } })
    expect(browserVoiceProblem()).toContain('web view cannot capture audio')
    expect(browserVoiceProblem()).not.toContain('HTTPS')
  })

  it('keeps the HTTPS line for a phone shell that fell back to the browser path', () => {
    Object.defineProperty(window, '__HUNDREDFOLD_NATIVE__', { configurable: true, value: { runtime: 'tauri', platform: 'ios' } })
    expect(browserVoiceProblem()).toContain('HTTPS')
  })
})
