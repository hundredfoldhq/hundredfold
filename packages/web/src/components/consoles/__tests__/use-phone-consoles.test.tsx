import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CONSOLES_LIST_STATE, usePhoneConsoles, type PhoneConsolesArgs } from '../use-phone-consoles'

const SESSIONS = [
  { id: 'chat-1', engine: 'claude', source: 'web' },
  { id: 'term-1', engine: 'terminal', source: 'terminal' },
]

function at(key: string, pathname = '/', search = '', state: unknown = null) {
  return { key, pathname, search, state }
}

function setup(overrides: Partial<PhoneConsolesArgs> = {}) {
  const showList = vi.fn()
  const initialProps: PhoneConsolesArgs = {
    mobile: true, onList: true, location: at('a'), frontId: null, sessions: SESSIONS, showList, ...overrides,
  }
  const hook = renderHook((props: PhoneConsolesArgs) => usePhoneConsoles(props), { initialProps })
  return { ...hook, showList, props: initialProps }
}

describe('usePhoneConsoles: the phone list view, chats or consoles', () => {
  it('shows the chat list until something asks for the consoles', () => {
    const { result } = setup()
    expect(result.current.shown).toBe(false)
  })

  it("an address carrying More's Consoles state shows the consoles list, in front of the pane", () => {
    const { result, rerender, showList, props } = setup({ onList: false })
    rerender({ ...props, location: at('b', '/', '', CONSOLES_LIST_STATE) })
    expect(showList).toHaveBeenCalledTimes(1)
    rerender({ ...props, onList: true, location: at('b', '/', '', CONSOLES_LIST_STATE) })
    expect(result.current.shown).toBe(true)
  })

  it('opens on the consoles list when the address it loads on asks for it', () => {
    const { result } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE) })
    expect(result.current.shown).toBe(true)
  })

  it("the bar's Chat, a bare address, puts the chat list back", () => {
    const { result, rerender, props } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE) })
    rerender({ ...props, location: at('b') })
    expect(result.current.shown).toBe(false)
  })

  it('an address naming a chat leaves the list as it is', () => {
    const { result, rerender, props } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE) })
    rerender({ ...props, location: at('b', '/', '?session=term-1') })
    expect(result.current.shown).toBe(true)
  })

  it('a console in front goes back to Consoles: the consoles list', () => {
    const { result, rerender, showList, props } = setup({ onList: false, frontId: 'term-1' })
    expect(result.current.backTo?.label).toBe('Consoles')
    act(() => result.current.backTo?.onClick())
    expect(showList).toHaveBeenCalledTimes(1)
    rerender({ ...props, onList: true })
    expect(result.current.shown).toBe(true)
  })

  it("a chat in front has no Consoles back; the header's own back shows the chat list", () => {
    const { result, rerender, showList, props } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE) })
    rerender({ ...props, location: at('a', '/', '', CONSOLES_LIST_STATE), onList: false, frontId: 'chat-1' })
    expect(result.current.backTo).toBeUndefined()
    act(() => result.current.onBack())
    expect(showList).toHaveBeenCalled()
    rerender({ ...props, location: at('a', '/', '', CONSOLES_LIST_STATE), onList: true, frontId: 'chat-1' })
    expect(result.current.shown).toBe(false)
  })

  it('leaving the list for the pane lets the next way back choose again', () => {
    const { result, rerender, props } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE) })
    rerender({ ...props, location: at('a', '/', '', CONSOLES_LIST_STATE), onList: false })
    // The Todos tab in front, then the bar's Chat: the page shows its list without a new address.
    rerender({ ...props, location: at('a', '/', '', CONSOLES_LIST_STATE), onList: true })
    expect(result.current.shown).toBe(false)
  })

  it('does nothing beyond the phone', () => {
    const { result, showList } = setup({ mobile: false, location: at('a', '/', '', CONSOLES_LIST_STATE), frontId: 'term-1' })
    expect(result.current.shown).toBe(false)
    expect(result.current.backTo).toBeUndefined()
    expect(showList).not.toHaveBeenCalled()
  })
})
