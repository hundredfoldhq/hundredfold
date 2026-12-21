import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CHATS_LIST_STATE, CONSOLES_LIST_STATE, useDeleteFromPhoneConsoles, usePhoneConsoles, type PhoneConsolesArgs } from '../use-phone-consoles'

const isConsole = (sessionId: string) => sessionId === 'term-1'

function at(key: string, pathname = '/', search = '', state: unknown = null) {
  return { key, pathname, search, state }
}

function setup(overrides: Partial<PhoneConsolesArgs> = {}) {
  const showList = vi.fn()
  const showPane = vi.fn()
  const initialProps: PhoneConsolesArgs = {
    mobile: true, onList: true, location: at('a'), navigationType: 'PUSH', frontId: null, isConsole, showList, showPane, ...overrides,
  }
  const hook = renderHook((props: PhoneConsolesArgs) => usePhoneConsoles(props), { initialProps })
  return { ...hook, showList, showPane, props: initialProps }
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

  it("an address carrying Chat's state puts the chat list in front of the pane", () => {
    const { result, rerender, showList, props } = setup({ onList: false, location: at('a', '/org') })
    rerender({ ...props, location: at('b', '/', '', CHATS_LIST_STATE) })
    expect(showList).toHaveBeenCalledTimes(1)
    rerender({ ...props, onList: true, location: at('b', '/', '', CHATS_LIST_STATE) })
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

  // "‹ Consoles" shows the list without a step of history, so Forward can land on the console's address with the
  // list still in front: the address names the console, so the console comes to the front.
  it('Back or Forward to an address naming a console, with the list in front, brings that console to the front', () => {
    const { rerender, showPane, props } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE), navigationType: 'POP' })
    rerender({ ...props, location: at('b', '/', '?session=term-1'), navigationType: 'POP' })
    expect(showPane).toHaveBeenCalledTimes(1)
  })

  it('Back or Forward to an address naming a chat leaves the list in front', () => {
    const { rerender, showPane, props } = setup({ location: at('a', '/', '', CONSOLES_LIST_STATE), navigationType: 'POP' })
    rerender({ ...props, location: at('b', '/', '?session=chat-1'), navigationType: 'POP' })
    expect(showPane).not.toHaveBeenCalled()
  })

  it('the address the page loads on, or a new one the page pushed, is not a step back or forward', () => {
    const { rerender, showPane, props } = setup({ location: at('a', '/', '?session=term-1'), navigationType: 'POP' })
    rerender({ ...props, location: at('b', '/', '?session=term-1'), navigationType: 'PUSH' })
    expect(showPane).not.toHaveBeenCalled()
  })

  it('a console already in front is left there', () => {
    const { rerender, showPane, props } = setup({ onList: false, navigationType: 'POP' })
    rerender({ ...props, onList: false, location: at('b', '/', '?session=term-1'), navigationType: 'POP' })
    expect(showPane).not.toHaveBeenCalled()
  })

  it('does nothing beyond the phone', () => {
    const { result, showList } = setup({ mobile: false, location: at('a', '/', '', CONSOLES_LIST_STATE), frontId: 'term-1' })
    expect(result.current.shown).toBe(false)
    expect(result.current.backTo).toBeUndefined()
    expect(showList).not.toHaveBeenCalled()
  })
})

describe('useDeleteFromPhoneConsoles: a delete from the phone\'s consoles list', () => {
  function run(pathAfter: string) {
    const deleteSession = vi.fn(async () => { window.history.replaceState(null, '', pathAfter) })
    const navigate = vi.fn()
    const { result } = renderHook(() => useDeleteFromPhoneConsoles(deleteSession, navigate))
    return { deleteSession, navigate, remove: result.current }
  }

  it('passes on what the list says of the session, so the page knows it is a console', async () => {
    const { deleteSession, remove } = run('/?session=other')
    await act(() => remove('term-a', { console: true }))
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith('term-a', { console: true })
  })

  it('keeps the consoles list in front when the delete leaves a bare address', async () => {
    const { navigate, remove } = run('/')
    await act(() => remove('term-a', { console: true }))
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/', { replace: true, state: CONSOLES_LIST_STATE })
  })

  it('leaves an address that names a session alone', async () => {
    const { navigate, remove } = run('/?session=other')
    await act(() => remove('term-a', { console: true }))
    expect(navigate).not.toHaveBeenCalled()
  })
})
