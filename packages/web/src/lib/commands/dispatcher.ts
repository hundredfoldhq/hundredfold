import { useEffect, useRef, useState } from 'react'
import { detectShortcutPlatform, type ShortcutPlatform } from '@/lib/shortcut-platform'
import { COMMAND_CATALOG, keybindingsFor } from './catalog'
import { formatKeyStroke } from './format'
import { focusInEditor, focusInTerminal, isModifierKey, matchesKeyStroke, sameKeyStroke } from './keys'
import { listAvailableCommands, runCommand } from './registry'
import type { AvailableCommand, CommandId, Keybinding, KeyStroke } from './types'

/** The event the desktop shell's menu raises on the window; `detail` is a command id (shell: src/shortcuts.rs). */
export const MENU_SHORTCUT_EVENT = 'hundredfold:menu-shortcut'

/**
 * A command the native menu and the page's own key handler can both deliver (Windows may give a key to
 * the menu and the WebView): the same command arriving from the other source inside this window is the
 * same press. A source repeating itself (a held key, two quick presses) is never suppressed.
 *
 * Limits, by design: it is time-based, so a menu activation that reaches a busy page later than this window
 * after the key would run twice, and a genuine second press arriving from the other source inside it is
 * taken for an echo. Where the OS gives a key to the menu or the page, never both (macOS, GTK), neither
 * can happen; Windows has not been run.
 */
const SAME_PRESS_MS = 150
type PressSource = 'key' | 'menu'
const lastRun = new Map<string, { at: number; source: PressSource }>()

/** Whether this delivery is the other source's echo of a press that already ran; records the press otherwise. */
function isEchoOfPress(id: string, source: PressSource, now: number): boolean {
  const before = lastRun.get(id)
  if (before && before.source !== source && now - before.at < SAME_PRESS_MS) return true
  lastRun.set(id, { at: now, source })
  return false
}

/** Test hook: forget which presses already ran. */
export function resetCommandPressMemory(): void {
  lastRun.clear()
}

export interface CommandDispatcherOptions {
  /** A modal is open: only Escape passes. */
  isModalOpen?: boolean
  /** The keyboard family to read `meta` under; detected from the host when absent (tests pin it). */
  platform?: ShortcutPlatform
  /** The palette. A chord's second key can close it before the chord runs, and while it is open the page's single plain
   *  keys are the palette's, not the page's: it is open from the key that asked for it, before its chunk has loaded and
   *  its input has taken the focus. */
  palette?: { isOpen: boolean; close: () => void }
}

/** How long after a chord's prefix a menu event still counts as its second key. A keyboard chord waits for ever, as in
 *  VS Code; a menu event is a mouse click as often as a key (macOS keeps Cmd+W away from the page), and a prefix left
 *  armed must not turn a later File > Close Tab into the chord's second half. */
export const MENU_CHORD_MS = 1500

interface ChordTarget { id: CommandId; second: KeyStroke }

interface Pending {
  first: KeyStroke
  /** When the prefix was pressed. */
  at: number
  /** The prefix key was a command of its own too (a browser's Mod+K opened Quick Open), so it already did something. */
  ranCommand: boolean
  /** The chords this prefix starts whose command is live. */
  chords: ChordTarget[]
}

const isFunctionKey = (key: string) => /^F([1-9]|1[0-2])$/.test(key)

/** Whether a field, or the palette, leaves this binding's first stroke alone: single plain keys are theirs. */
function blockedWhileEditing(stroke: KeyStroke): boolean {
  if ((stroke.modifiers ?? []).length > 0) return false
  return stroke.key !== 'Escape' && !isFunctionKey(stroke.key)
}

/** The strokes a command's own single-key bindings are, which is what its menu item stands for. */
function singleStrokesOf(id: CommandId): KeyStroke[] {
  const meta = COMMAND_CATALOG.find(candidate => candidate.id === id)
  if (!meta) return []
  return keybindingsFor(meta).filter(binding => binding.sequence.length === 1).map(binding => binding.sequence[0])
}

/** What the page says while a chord waits for its second key. */
export function chordHint(first: KeyStroke, platform: ShortcutPlatform): string {
  return `${formatKeyStroke(first, platform)} was pressed. Waiting for the second key…`
}

/** Where a first key is pressed, which decides which of the bindings it may run. */
interface KeyContext {
  family: ShortcutPlatform
  editing: boolean
  inTerminal: boolean
  modalOpen: boolean
  /** The palette is open, though its input may not have the focus yet (its chunk is still loading). */
  paletteOpen: boolean
}

/**
 * Whether the guards let a binding's first stroke run here. The modal guard lets only Escape through. Off a Mac,
 * `meta` is Ctrl, and Ctrl+\, Ctrl+W and the rest are the terminal's own keys (SIGQUIT, delete-word): a key a
 * browser could reach keeps out of the terminal unless the app owns it outright. A field's own keys stay its own, and so do the keys
 * of an open palette: whatever is typed after the key that opened it is meant for it.
 */
function guardsAllow(first: KeyStroke, binding: Keybinding, ctx: KeyContext): boolean {
  if (ctx.modalOpen && first.key !== 'Escape') return false
  const terminalKey = ctx.family !== 'mac' && (first.modifiers ?? []).includes('meta') && !binding.winsInTerminal
  if (terminalKey && ctx.inTerminal) return false
  return !((ctx.editing || ctx.paletteOpen) && blockedWhileEditing(first))
}

interface Matches {
  single: AvailableCommand | null
  prefix: KeyStroke | null
  chords: ChordTarget[]
}

/** What a first key means: the command it runs, and the chords it starts. */
function matchFirstKey(e: KeyboardEvent, ctx: KeyContext): Matches {
  const found: Matches = { single: null, prefix: null, chords: [] }
  for (const command of listAvailableCommands()) {
    for (const binding of command.keybindings) {
      const first = binding.sequence[0]
      if (!matchesKeyStroke(e, first, ctx.family) || !guardsAllow(first, binding, ctx)) continue
      if (binding.sequence.length === 2) {
        found.prefix = first
        found.chords.push({ id: command.meta.id, second: binding.sequence[1] })
      } else if (!found.single) {
        found.single = command
      }
    }
  }
  return found
}

/** A prefix that ran a command of its own (Mod+K on the web) lets a modified key, or a function key, that ends no
 *  chord go on as an ordinary key, so the Mod+K that opened the palette can close it and F1 can swap it for the
 *  command list. Anything else that ends no chord is spent: plain typing goes to the palette and runs nothing. */
function goesOnAsFirstKey(e: KeyboardEvent, pending: Pending): boolean {
  return pending.ranCommand && (e.ctrlKey || e.metaKey || e.altKey || isFunctionKey(e.key))
}

/** The one dispatcher's state and handlers, apart from React: the page's keys, one chord's wait, the menu. */
class Dispatcher {
  private pending: Pending | null = null
  // Events the capture phase has already taken as a chord's second key, which the bubble phase must not read again.
  private readonly taken = new WeakSet<Event>()

  constructor(
    private readonly family: ShortcutPlatform,
    private readonly latest: { current: CommandDispatcherOptions },
    private readonly setHint: (hint: string | null) => void,
  ) {}

  disarm = (): void => {
    this.pending = null
    this.setHint(null)
  }

  private completeChord(target: ChordTarget, source: PressSource): void {
    const palette = this.latest.current.palette
    if (palette?.isOpen) palette.close()
    // The second key may also be a menu item on its own (Mod+W is Close Tab): its echo from the other source is this press.
    const now = Date.now()
    for (const meta of COMMAND_CATALOG) {
      if (singleStrokesOf(meta.id).some(stroke => sameKeyStroke(stroke, target.second))) isEchoOfPress(meta.id, source, now)
    }
    runCommand(target.id)
  }

  /** In the capture phase, ahead of any field that would take the key: the second key of a waiting chord. */
  onSecondKey = (e: KeyboardEvent): void => {
    const pending = this.pending
    if (!pending || isModifierKey(e.key) || e.repeat) return
    const match = pending.chords.find(chord => matchesKeyStroke(e, chord.second, this.family))
    if (!match && goesOnAsFirstKey(e, pending)) {
      this.disarm()
      return
    }
    this.taken.add(e)
    this.disarm()
    if (!match) {
      // A prefix that did nothing itself (the desktop app's Mod+K) leaves no palette to type into: the key ends the
      // chord and is spent, as in VS Code, rather than landing in the composer. Escape too: in a focused terminal it
      // would go on to the program running there, which may read it as an interrupt.
      if (!pending.ranCommand) {
        // Stopped as well as cancelled: a composer reads Enter as send from its own handler, whatever the default was.
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    e.preventDefault()
    e.stopPropagation()
    this.completeChord(match, 'key')
  }

  onFirstKey = (e: KeyboardEvent): void => {
    if (this.taken.has(e) || isModifierKey(e.key)) return
    const ctx: KeyContext = { family: this.family, editing: focusInEditor(), inTerminal: focusInTerminal(), modalOpen: this.latest.current.isModalOpen === true, paletteOpen: this.latest.current.palette?.isOpen === true }
    const { single, prefix, chords } = matchFirstKey(e, ctx)
    if (!single && !prefix) return
    e.preventDefault()
    if (prefix) {
      this.pending = { first: prefix, at: Date.now(), ranCommand: single !== null, chords }
      // A prefix that opened the palette needs no hint: the palette is the feedback, and the hint would flash on every search.
      this.setHint(single ? null : chordHint(prefix, this.family))
    }
    if (single && !isEchoOfPress(single.meta.id, 'key', Date.now())) single.run()
  }

  /** A menu item that is the second key of a waiting chord completes it, and its own action does not run. */
  private menuAsSecondKey(id: CommandId, waiting: Pending): void {
    const strokes = singleStrokesOf(id)
    const match = waiting.chords.find(chord => strokes.some(stroke => sameKeyStroke(stroke, chord.second)))
    this.disarm()
    // Taken as the second key either way: a key that ends no chord does nothing, as a key would.
    if (match) this.completeChord(match, 'menu')
  }

  /** The desktop shell's menu: it takes a key before the page can (macOS) and says which command it was. */
  onMenu = (e: Event): void => {
    const id = (e as CustomEvent<unknown>).detail
    const named = typeof id === 'string' ? COMMAND_CATALOG.find(meta => meta.id === id) : undefined
    if (!named) return
    if (this.pending) {
      // Past the window the prefix is a stale one: it is dropped, and the menu item is only itself.
      if (Date.now() - this.pending.at <= MENU_CHORD_MS) {
        this.menuAsSecondKey(named.id, this.pending)
        return
      }
      this.disarm()
    }
    const target = listAvailableCommands().find(command => command.meta.id === named.id)
    if (!target) return
    if (this.latest.current.isModalOpen && !singleStrokesOf(target.meta.id).some(stroke => stroke.key === 'Escape')) return
    if (!isEchoOfPress(target.meta.id, 'menu', Date.now())) target.run()
  }
}

/**
 * The one keyboard dispatcher of the app: every command's keys, chords included, plus the desktop menu.
 * Mounted once, in the app shell. Returns the hint to show while a chord is pending, else null.
 *
 * A chord's first key waits for the second (as in VS Code); an unknown second key cancels it and does
 * nothing else. A first key that is also a command of its own (a browser's Mod+K) runs that command and
 * arms the chord too. The second key is read in the capture phase so a field that has taken the focus
 * (the palette's input) never swallows it. A menu event within `MENU_CHORD_MS` of the prefix that completes a
 * chord is its second key, and the menu's own action does not run (on macOS Mod+W reaches the page that way,
 * never as a key); a later one drops the chord and runs as itself.
 */
export function useCommandDispatcher(options: CommandDispatcherOptions = {}): string | null {
  const [hint, setHint] = useState<string | null>(null)
  const latest = useRef(options)
  useEffect(() => { latest.current = options })
  const platform = options.platform

  useEffect(() => {
    const dispatcher = new Dispatcher(platform ?? detectShortcutPlatform(), latest, setHint)
    window.addEventListener('keydown', dispatcher.onSecondKey, true)
    window.addEventListener('keydown', dispatcher.onFirstKey)
    window.addEventListener(MENU_SHORTCUT_EVENT, dispatcher.onMenu)
    // A prefix left behind by a click or another window would wait for ever.
    window.addEventListener('blur', dispatcher.disarm)
    window.addEventListener('pointerdown', dispatcher.disarm, true)
    return () => {
      window.removeEventListener('keydown', dispatcher.onSecondKey, true)
      window.removeEventListener('keydown', dispatcher.onFirstKey)
      window.removeEventListener(MENU_SHORTCUT_EVENT, dispatcher.onMenu)
      window.removeEventListener('blur', dispatcher.disarm)
      window.removeEventListener('pointerdown', dispatcher.disarm, true)
    }
  }, [platform])

  return hint
}
