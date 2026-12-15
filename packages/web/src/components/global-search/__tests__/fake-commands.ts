import { useEffect, useSyncExternalStore } from "react"
import { vi, type Mock } from "vitest"
import type { AvailableCommand, CommandHandler, CommandId, CommandMeta } from "@/lib/commands"

/* A registry of the tests' own, standing in for `@/lib/commands`' runtime half:
 * `useRegisterCommands` and `useAvailableCommands`. The palette's tests are about
 * what the palette does with whatever commands exist, so the commands are
 * fixtures here — their titles and bindings do not move when the catalogue does.
 * The real `formatKeybinding` is kept, because the binding column is meant to
 * show exactly what it returns. */

const id = (value: string) => value as CommandId
const key = (k: string, ...modifiers: ("meta" | "ctrl" | "shift" | "alt")[]) => ({ key: k, modifiers })

/** What the registry already holds when the palette mounts: every command that
 *  is not the palette's own. Each one's handler is a spy in `runs`. */
export const FIXTURES: CommandMeta[] = [
  { id: id("new-chat"), title: "New Chat", category: "Chat", keybindings: [{ sequence: [key("n")] }] },
  { id: id("open-settings"), title: "Open Settings", category: "Preferences", keybindings: [{ sequence: [key(",", "meta")] }] },
  {
    id: id("keyboard-shortcuts"), title: "Keyboard Shortcuts", category: "Help", aliases: ["hotkeys"],
    keybindings: [{ sequence: [key("k", "meta"), key("s", "meta")] }, { sequence: [key("?")] }],
  },
  { id: id("close-all-tabs"), title: "Close All Tabs", category: "View", keybindings: [{ sequence: [key("k", "meta"), key("w", "meta")] }] },
  { id: id("toggle-sidebar"), title: "Toggle Sidebar", category: "View", keybindings: [{ sequence: [key("b", "meta")] }] },
  { id: id("quick-open"), title: "Quick Open", category: "View", palette: false },
  // The palette's own four: it registers their handlers itself.
  { id: id("todo-assign"), title: "Assign…", category: "Todo" },
  { id: id("todo-move"), title: "Move…", category: "Todo" },
  { id: id("todo-new"), title: "New…", category: "Todo" },
  { id: id("cron-run"), title: "Run Now…", category: "Cron" },
]

const OWN = new Set(["todo-assign", "todo-move", "todo-new", "cron-run"])

/** A spy per fixture command that is not the palette's, reset by `resetFakeCommands`. */
export const runs: Record<string, Mock<() => void>> = {}

let registrations: Partial<Record<CommandId, CommandHandler>>[] = []
let version = 0
const listeners = new Set<() => void>()
const bump = () => { version += 1; listeners.forEach(listen => listen()) }

/** Disabled commands, by id: a command with `enabled: false` is not available. */
export const disabled = new Set<string>()

export function resetFakeCommands() {
  registrations = []
  disabled.clear()
  for (const meta of FIXTURES) if (!OWN.has(meta.id)) runs[meta.id] = vi.fn()
  localStorage.clear()
  bump()
}
resetFakeCommands()

export function useFakeRegisterCommands(handlers: Partial<Record<CommandId, CommandHandler>>): void {
  useEffect(() => {
    registrations = [...registrations, handlers]
    bump()
    return () => { registrations = registrations.filter(entry => entry !== handlers); bump() }
  }, [handlers])
}

export function useFakeAvailableCommands(): AvailableCommand[] {
  useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb) } }, () => version)
  const out: AvailableCommand[] = []
  for (const meta of FIXTURES) {
    if (disabled.has(meta.id)) continue
    const registered = [...registrations].reverse().map(entry => entry[meta.id]).find(Boolean)
    const run = registered?.run ?? (OWN.has(meta.id) ? undefined : runs[meta.id])
    if (!run) continue
    out.push({ meta, keybindings: meta.keybindings ?? [], run })
  }
  return out
}

/** The `vi.mock` factory body: the real module, with its runtime half swapped. */
export async function withFakeRegistry(original: () => Promise<typeof import("@/lib/commands")>) {
  return {
    ...(await original()),
    useAvailableCommands: useFakeAvailableCommands,
    useRegisterCommands: useFakeRegisterCommands,
  }
}
