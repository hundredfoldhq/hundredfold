import { nativeBridge } from '@/platform/native-bridge'

/**
 * The keyboard family a shortcut is read under. The "primary" modifier (the one a
 * shortcut is written with: ⌘T, Ctrl+T) is Command on macOS and Control everywhere else.
 */
export type ShortcutPlatform = 'mac' | 'windows' | 'linux' | 'other'

/** What the page can ask about its host: the native shell's own word first, then the browser's. */
export interface PlatformSignals {
  shellPlatform?: string | null
  userAgentDataPlatform?: string | null
  platform?: string | null
  userAgent?: string | null
}

function classify(text: string | null | undefined): ShortcutPlatform | null {
  const value = (text ?? '').toLowerCase()
  if (!value) return null
  // iPadOS reports a Mac, and an iPad keyboard shortcuts with Command: iOS is the Apple family too.
  if (/mac|darwin|iphone|ipad|ipod|ios/.test(value)) return 'mac'
  if (/win/.test(value)) return 'windows'
  if (/linux|x11|android|cros|bsd/.test(value)) return 'linux'
  return null
}

/** The platform for a set of signals. The shell's answer wins: a WebView's user agent says what engine it is, not what OS. */
export function platformFromSignals(signals: PlatformSignals): ShortcutPlatform {
  return classify(signals.shellPlatform)
    ?? classify(signals.userAgentDataPlatform)
    ?? classify(signals.platform)
    ?? classify(signals.userAgent)
    ?? 'other'
}

export function detectShortcutPlatform(): ShortcutPlatform {
  if (typeof navigator === 'undefined') return 'other'
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  return platformFromSignals({
    shellPlatform: nativeBridge()?.platform,
    userAgentDataPlatform: nav.userAgentData?.platform,
    platform: nav.platform,
    userAgent: nav.userAgent,
  })
}

/** The modifier flags a keyboard event carries, which is all the matching reads. */
export interface ModifierState {
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  getModifierState?: (key: string) => boolean
}

/**
 * Whether the event is AltGr: Windows and many Linux layouts report it as Ctrl+Alt, and it is how
 * a person types `@`, `{` or `[` on a German or Polish layout. A shortcut must never take it.
 */
export function isAltGraph(event: ModifierState): boolean {
  return event.ctrlKey && event.altKey && event.getModifierState?.('AltGraph') === true
}

/** Whether the event holds the platform's primary modifier and not its other one (Ctrl on a Mac, the logo key elsewhere). */
export function primaryModifierOnly(event: ModifierState, platform: ShortcutPlatform): boolean {
  if (platform === 'mac') return event.metaKey && !event.ctrlKey
  return event.ctrlKey && !event.metaKey && !isAltGraph(event)
}

/** The literal Control key (Ctrl+Tab is Control on a Mac too, never Command). */
export function controlOnly(event: ModifierState): boolean {
  return event.ctrlKey && !event.metaKey && !isAltGraph(event)
}

const SYMBOLS = {
  mac: { primary: '⌘', ctrl: '⌃', shift: '⇧', alt: '⌥', join: '' },
  other: { primary: 'Ctrl', ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', join: '+' },
} as const

/** The labels a modifier shows as under a platform: glyphs on a Mac, words elsewhere. */
export function modifierLabels(platform: ShortcutPlatform): (typeof SYMBOLS)[keyof typeof SYMBOLS] {
  return platform === 'mac' ? SYMBOLS.mac : SYMBOLS.other
}
