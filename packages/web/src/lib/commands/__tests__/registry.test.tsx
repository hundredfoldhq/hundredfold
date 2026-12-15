import { act, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HundredfoldNativeBridge } from '@/platform/native-bridge'
import { resetCommandRegistry, runCommand, useAvailableCommands, useRegisterCommands } from '../registry'
import type { CommandHandler, CommandId } from '../types'

type Handlers = Partial<Record<CommandId, CommandHandler>>

function Registrar({ handlers }: { handlers: Handlers }) {
  useRegisterCommands(handlers)
  return null
}

const asDesktopApp = () => { window.__HUNDREDFOLD_NATIVE__ = { runtime: 'tauri', platform: 'linux' } as HundredfoldNativeBridge }
const ids = (commands: { meta: { id: string } }[]) => commands.map(command => command.meta.id)

beforeEach(() => resetCommandRegistry())
afterEach(() => { delete window.__HUNDREDFOLD_NATIVE__ })

describe('registering commands', () => {
  it('lists a command once something registers it, and runs the handler', () => {
    const run = vi.fn()
    const { result } = renderHook(() => useAvailableCommands())
    expect(ids(result.current)).toEqual([])

    render(<Registrar handlers={{ 'new-chat': { run } }} />)

    expect(ids(result.current)).toEqual(['new-chat'])
    expect(runCommand('new-chat')).toBe(true)
    expect(run).toHaveBeenCalledOnce()
    result.current[0].run()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('carries the catalog entry and this host\'s keys with each command', () => {
    render(<Registrar handlers={{ 'quick-open': { run: vi.fn() } }} />)
    const { result } = renderHook(() => useAvailableCommands())
    const [open] = result.current
    expect(open.meta.title).toBe('Quick Open')
    // A browser: Mod+K, not the desktop's Mod+P.
    expect(open.keybindings.map(kb => kb.sequence.map(s => s.key).join(''))).toEqual(['k'])
  })

  it('lets the registration mounted last win an id, and falls back when it unmounts', () => {
    const first = vi.fn()
    const second = vi.fn()
    render(<Registrar handlers={{ 'new-chat': { run: first } }} />)
    const later = render(<Registrar handlers={{ 'new-chat': { run: second } }} />)

    runCommand('new-chat')
    expect(second).toHaveBeenCalledOnce()
    expect(first).not.toHaveBeenCalled()

    later.unmount()
    runCommand('new-chat')
    expect(first).toHaveBeenCalledOnce()
  })

  it('removes a command when its owner unmounts', () => {
    const run = vi.fn()
    const { result } = renderHook(() => useAvailableCommands())
    const owner = render(<Registrar handlers={{ 'new-chat': { run } }} />)
    expect(ids(result.current)).toEqual(['new-chat'])

    owner.unmount()

    expect(ids(result.current)).toEqual([])
    expect(runCommand('new-chat')).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('calls the latest handler after a re-render, without telling the palette', () => {
    const calls: string[] = []
    const { result } = renderHook(() => useAvailableCommands())
    const view = render(<Registrar handlers={{ 'new-chat': { run: () => calls.push('old') } }} />)
    const before = result.current
    view.rerender(<Registrar handlers={{ 'new-chat': { run: () => calls.push('new') } }} />)

    runCommand('new-chat')
    expect(calls).toEqual(['new'])
    // Same list: a closure changing is not news.
    expect(result.current).toBe(before)
  })

  it('leaves a disabled command out, makes it do nothing, and brings it back when enabled', () => {
    const run = vi.fn()
    const { result } = renderHook(() => useAvailableCommands())
    const view = render(<Registrar handlers={{ 'copy-chat': { run, enabled: false } }} />)
    expect(ids(result.current)).toEqual([])
    expect(runCommand('copy-chat')).toBe(false)
    expect(run).not.toHaveBeenCalled()

    view.rerender(<Registrar handlers={{ 'copy-chat': { run, enabled: true } }} />)
    expect(ids(result.current)).toEqual(['copy-chat'])
    expect(runCommand('copy-chat')).toBe(true)

    view.rerender(<Registrar handlers={{ 'copy-chat': { run, enabled: false } }} />)
    expect(ids(result.current)).toEqual([])
  })

  it('does not fall through to an older registration under a disabled newer one', () => {
    const older = vi.fn()
    render(<Registrar handlers={{ 'copy-chat': { run: older } }} />)
    render(<Registrar handlers={{ 'copy-chat': { run: vi.fn(), enabled: false } }} />)
    expect(runCommand('copy-chat')).toBe(false)
    expect(older).not.toHaveBeenCalled()
  })

  it('tells a mounted list when a registration arrives later', () => {
    const { result } = renderHook(() => useAvailableCommands())
    act(() => { render(<Registrar handlers={{ 'next-session': { run: vi.fn() } }} />) })
    expect(ids(result.current)).toEqual(['next-session'])
  })

  it('lists commands in catalog order, whichever registered first', () => {
    render(<Registrar handlers={{ 'copy-chat': { run: vi.fn() } }} />)
    render(<Registrar handlers={{ 'new-chat': { run: vi.fn() }, 'quick-open': { run: vi.fn() } }} />)
    const { result } = renderHook(() => useAvailableCommands())
    expect(ids(result.current)).toEqual(['quick-open', 'new-chat', 'copy-chat'])
  })
})

describe('the host filter', () => {
  it('leaves a desktop-only command out of a browser, handler or not', () => {
    const run = vi.fn()
    render(<Registrar handlers={{ 'reload-window': { run }, 'switch-gateway': { run }, 'new-chat': { run } }} />)
    const { result } = renderHook(() => useAvailableCommands())
    expect(ids(result.current)).toEqual(['new-chat'])
    expect(runCommand('reload-window')).toBe(false)
    expect(runCommand('switch-gateway')).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps a command whose key only the desktop app has, and runs it from the palette in a browser', () => {
    const run = vi.fn()
    render(<Registrar handlers={{ 'reopen-tab': { run } }} />)
    const { result } = renderHook(() => useAvailableCommands())
    expect(ids(result.current)).toEqual(['reopen-tab'])
    expect(result.current[0].keybindings).toEqual([])
    expect(runCommand('reopen-tab')).toBe(true)
    expect(run).toHaveBeenCalledOnce()
  })

  it('has the desktop-only commands in the desktop app', () => {
    asDesktopApp()
    const run = vi.fn()
    render(<Registrar handlers={{ 'reload-window': { run }, 'new-tab': { run }, 'switch-gateway': { run } }} />)
    const { result } = renderHook(() => useAvailableCommands())
    expect(ids(result.current)).toEqual(['new-tab', 'switch-gateway', 'reload-window'])
    expect(runCommand('reload-window')).toBe(true)
  })

  it('hands over only the keys of this host', () => {
    asDesktopApp()
    render(<Registrar handlers={{ 'show-commands': { run: vi.fn() } }} />)
    const { result } = renderHook(() => useAvailableCommands())
    expect(result.current[0].keybindings).toHaveLength(2)
    delete window.__HUNDREDFOLD_NATIVE__
    const web = renderHook(() => useAvailableCommands())
    expect(web.result.current[0].keybindings).toHaveLength(1)
  })
})

describe('runCommand', () => {
  it('is false for a command nobody registered', () => {
    expect(runCommand('split-right')).toBe(false)
  })
})
