import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { isNativeShell } from '@/lib/app-shell'
import { COMMAND_CATALOG, currentHost, keybindingsFor, onHost } from './catalog'
import type { AvailableCommand, CommandHandler, CommandId, CommandMeta } from './types'

type Handlers = Partial<Record<CommandId, CommandHandler>>

interface Registration {
  /** Mount order: the registration mounted last wins an id. */
  order: number
  handlers: Handlers
}

const registrations: Registration[] = []
const listeners = new Set<() => void>()
let nextOrder = 0
let version = 0
/** Which ids are live and enabled, so a render that changes only a closure tells nobody. */
let shape = ''

function liveHandler(id: CommandId): CommandHandler | undefined {
  for (let i = registrations.length - 1; i >= 0; i--) {
    const handler = registrations[i].handlers[id]
    if (handler) return handler
  }
  return undefined
}

/** The commands registered with their own `meta`, in the order they were mounted. */
function ownCommands(): CommandMeta[] {
  const found = new Map<CommandId, CommandMeta>()
  for (const { handlers } of registrations) {
    for (const [id, handler] of Object.entries(handlers) as [CommandId, CommandHandler][]) {
      if (handler?.meta) found.set(id, handler.meta)
    }
  }
  return [...found.values()]
}

function shapeOfRegistry(): string {
  let out = ''
  for (const meta of COMMAND_CATALOG) {
    const handler = liveHandler(meta.id)
    if (handler) out += `${meta.id}:${handler.enabled === false ? 0 : 1};`
  }
  for (const meta of ownCommands()) out += `${JSON.stringify(meta)}:${liveHandler(meta.id)?.enabled === false ? 0 : 1};`
  return out
}

function refresh(): void {
  const next = shapeOfRegistry()
  if (next === shape) return
  shape = next
  version += 1
  for (const listener of [...listeners]) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const getVersion = () => version

/**
 * Registers the behaviour of the commands a component owns. The catalog says what a command is and
 * which keys run it; this says what it does right now. The registration mounted last wins an id, and
 * unmounting removes it, so the command falls back to the next one down or is gone. Pass a handler
 * with `enabled: false` (or none) where the command does not apply: the palette leaves it out and its
 * key does nothing.
 *
 * Handlers may close over fresh state on every render: the registry always calls the latest ones.
 */
export function useRegisterCommands(handlers: Handlers): void {
  const [registration] = useState<Registration>(() => ({ order: 0, handlers }))
  useEffect(() => {
    registration.order = nextOrder++
    registrations.push(registration)
    refresh()
    return () => {
      const at = registrations.indexOf(registration)
      if (at >= 0) registrations.splice(at, 1)
      refresh()
    }
  }, [registration])
  // After the registration effect on the first render, so the first push already carries these.
  useEffect(() => {
    registration.handlers = handlers
    refresh()
  })
}

function availableFor(meta: CommandMeta, host: ReturnType<typeof currentHost>): AvailableCommand {
  return { meta, keybindings: keybindingsFor(meta, host), run: () => { runCommand(meta.id) } }
}

/** The commands this host has that have a live, enabled handler right now, in catalog order. Read at call time; no subscription. */
export function listAvailableCommands(): AvailableCommand[] {
  const host = currentHost()
  const out: AvailableCommand[] = []
  for (const meta of [...COMMAND_CATALOG, ...ownCommands()]) {
    if (!onHost(meta.host, host)) continue
    const handler = liveHandler(meta.id)
    if (handler && handler.enabled !== false) out.push(availableFor(meta, host))
  }
  return out
}

/** The same list, re-rendering the caller when a command appears, disappears or is enabled or disabled. */
export function useAvailableCommands(): AvailableCommand[] {
  const seen = useSyncExternalStore(subscribe, getVersion, getVersion)
  const native = isNativeShell()
  // `seen` and `native` are what the list depends on, though the body reads them through the registry.
  return useMemo(() => listAvailableCommands(), [seen, native])
}

/** Runs a command's live handler. False when the command has none, is disabled, or does not exist on this host. */
export function runCommand(id: CommandId): boolean {
  const meta = COMMAND_CATALOG.find(candidate => candidate.id === id) ?? liveHandler(id)?.meta
  if (!meta) return false
  if (!onHost(meta.host)) return false
  const handler = liveHandler(id)
  if (!handler || handler.enabled === false) return false
  handler.run()
  return true
}

/** Test hook: drop every registration. */
export function resetCommandRegistry(): void {
  registrations.length = 0
  shape = ''
  version += 1
  for (const listener of [...listeners]) listener()
}
