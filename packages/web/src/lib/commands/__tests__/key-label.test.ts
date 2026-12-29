import { describe, expect, it } from 'vitest'
import { commandKeyLabel } from '../key-label'

describe('commandKeyLabel: the key a label beside a menu item or button names', () => {
  it('is quick open\'s own key on each host: Mod+P in the desktop app, Mod+K in a browser', () => {
    expect(commandKeyLabel('quick-open', { host: 'desktop', platform: 'linux' })).toBe('Ctrl+P')
    expect(commandKeyLabel('quick-open', { host: 'web', platform: 'windows' })).toBe('Ctrl+K')
    expect(commandKeyLabel('quick-open', { host: 'desktop', platform: 'mac' })).toBe('⌘P')
    expect(commandKeyLabel('quick-open', { host: 'web', platform: 'mac' })).toBe('⌘K')
  })

  it('names no key a browser keeps for itself', () => {
    expect(commandKeyLabel('close-tab', { host: 'web', platform: 'linux' })).toBeUndefined()
    expect(commandKeyLabel('close-tab', { host: 'desktop', platform: 'linux' })).toBe('Ctrl+W')
  })

  it('is nothing for a command with no key', () => {
    expect(commandKeyLabel('close-other-tabs', { host: 'desktop', platform: 'linux' })).toBeUndefined()
  })
})
