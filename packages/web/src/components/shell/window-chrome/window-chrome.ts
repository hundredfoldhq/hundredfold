import type { HundredfoldNativeBridge, NativeWindowControls } from '@/platform/native-bridge'
import { nativeBridge } from '@/platform/native-bridge'

/**
 * Who draws the window's title bar.
 *
 * The desktop shell drops the operating system's title bar and the page's own top row takes its place
 * (the sidebar header and each pane's tab strip). What is left of the frame depends on the OS the shell names:
 *
 * - `macos-overlay`: the native window buttons stay, drawn over the page's top-left; the page reserves their width.
 * - `custom-controls`: Windows and Linux draw no frame, so the page draws minimise, maximise and close, top right.
 *
 * `null` is everything else — a browser, an installed web app, iOS and Android, and a desktop shell that predates the
 * window controls (which still has its OS title bar) — and it renders exactly as before.
 */
export type WindowChromeKind = 'macos-overlay' | 'custom-controls'

export function windowChromeKind(bridge: Pick<HundredfoldNativeBridge, 'runtime' | 'platform' | 'windowControls'> | undefined): WindowChromeKind | null {
  if (bridge?.runtime !== 'tauri' || !bridge.windowControls) return null
  switch (bridge.platform) {
    case 'macos': return 'macos-overlay'
    case 'windows':
    case 'linux': return 'custom-controls'
    default: return null
  }
}

/** The kind this document runs under. The shell fixes it before the page loads, so it is read once. */
let current: { kind: WindowChromeKind | null; controls: NativeWindowControls | undefined } | undefined
function runtime() {
  const bridge = nativeBridge()
  return (current ??= { kind: windowChromeKind(bridge), controls: bridge?.windowControls })
}

export function currentWindowChromeKind(): WindowChromeKind | null {
  return runtime().kind
}

export function currentWindowControls(): NativeWindowControls | undefined {
  return runtime().controls
}

/** Forgets the kind read from the bridge. Tests set up a bridge per case. */
export function resetWindowChromeForTests(): void {
  current = undefined
}

/**
 * The attribute that makes an element move the window when it is pressed (the shell's own drag script reads it:
 * a press whose target is this element and no child). Only on a desktop shell that drew its own title bar.
 *
 * Put it on the empty space of a top row, never on something a person presses or drags for another reason:
 * the script ignores a press that lands on a child, but a draggable element (a lone tab's label) that carries
 * it would lose its own drag to the window's.
 */
export function dragRegionProps(kind: WindowChromeKind | null = currentWindowChromeKind(), enabled = true): { 'data-tauri-drag-region'?: '' } {
  return kind === null || !enabled ? {} : { 'data-tauri-drag-region': '' }
}

/** What a key does for the window itself, where the page has taken the native menu bar's place. */
export type WindowKeyAction = 'reload' | 'close-window'

/** Whether focus is in the embedded terminal (xterm), whose Ctrl+R is the shell's reverse search. */
function focusInTerminal(): boolean {
  const active = document.activeElement
  return active instanceof Element && active.closest('.xterm') !== null
}

/**
 * The window keys of the menu the shell hides on Windows and Linux (Reload, Close Window). A hidden native menu
 * stops owning its accelerators on GTK, so the page answers them itself: Ctrl+R and Ctrl+Shift+R reload, Ctrl+Shift+W
 * closes the window. Ctrl+R is left to the terminal while it has focus; Ctrl+Shift+R still reloads there.
 */
export function windowKeyAction(event: KeyboardEvent, kind: WindowChromeKind | null = currentWindowChromeKind()): WindowKeyAction | null {
  if (kind !== 'custom-controls' || !isPlainControlChord(event)) return null
  const key = event.key.toLowerCase()
  if (key === 'r') return event.shiftKey || !focusInTerminal() ? 'reload' : null
  return key === 'w' && event.shiftKey ? 'close-window' : null
}

/** Control held, with no Alt or Meta, on a key nothing else already handled. */
function isPlainControlChord(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.altKey && !event.metaKey && !event.defaultPrevented
}

/** Runs the window key's action; the reload and the close are the same ones the shell's menu items run. */
export function runWindowKeyAction(action: WindowKeyAction, controls: NativeWindowControls | undefined = currentWindowControls()): void {
  if (action === 'reload') window.location.reload()
  else void controls?.close().catch(() => {})
}
