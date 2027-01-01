/**
 * A value for every `--affine-*` variable the editor asks for. The names are the editor's; the values are ours.
 * `theme.test.ts` reads the editor's own sources and fails on a name that is missing here.
 */
import type { Palette } from './palette'

/** The colours the editor offers for marked text, tags and lines. */
const HUES = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey', 'magenta'] as const

const named = <T>(names: readonly T[], value: (name: T) => [string, string]) => Object.fromEntries(names.map(value))

function hueVariables(p: Palette): Record<string, string> {
  return {
    ...named(HUES, (hue) => [`--affine-text-highlight-${hue}`, p.tint(p[hue], 28)]),
    ...named(HUES, (hue) => [`--affine-text-highlight-foreground-${hue}`, p[hue]]),
    ...named(HUES, (hue) => [`--affine-palette-line-${hue}`, p[hue]]),
    ...named(HUES, (hue) => [`--affine-palette-shape-${hue}`, p.tint(p[hue], 55, '#ffffff')]),
    ...named(HUES, (hue) => [`--affine-multi-players-${hue}`, p[hue]]),
    ...named(HUES, (hue) => [`--affine-tag-${hue}`, p.tint(p[hue], 18, p.surface)]),
    '--affine-palette-line-black': p.ink,
    '--affine-palette-line-white': p.surface,
    '--affine-palette-transparent': '#00000000',
    '--affine-multi-players-brown': p.tint(p.orange, 60, p.ink),
    '--affine-tag-gray': p.tint(p.grey, 18, p.surface),
    '--affine-tag-pink': p.tint(p.magenta, 12, p.surface),
    '--affine-tag-white': p.surface,
    '--affine-blue': p.blue,
    '--affine-blue-100': p.tint(p.blue, 15, p.surface),
    '--affine-blue-600': p.blue,
    '--affine-blue-700': p.tint(p.blue, 85, p.ink),
  }
}

/** "white" is the editor's word for the surface and "black" for the ink, so both turn with the theme. */
function inkVariables(p: Palette): Record<string, string> {
  return {
    ...named([10, 30, 50, 60, 80, 90], (n) => [`--affine-white-${n}`, p.tint(p.surface, n)]),
    ...named([10, 30, 50, 60, 80, 90], (n) => [`--affine-black-${n}`, p.tint(p.ink, n)]),
    '--affine-white': p.surface,
    '--affine-black': p.ink,
    '--affine-pure-white': '#ffffff',
    '--affine-pure-black-20': '#00000033',
  }
}

function surfaceVariables(p: Palette): Record<string, string> {
  return {
    '--affine-background-color': p.surface,
    '--affine-background-primary-color': p.surface,
    '--affine-background-secondary-color': p.sunken,
    '--affine-background-tertiary-color': p.tint(p.ink, 5, p.surface),
    '--affine-background-code-block': p.sunken,
    '--affine-background-kanban-card-color': p.surface,
    '--affine-background-modal-color': p.tint('#000000', 40),
    '--affine-background-overlay-panel-color': p.raised,
    '--affine-background-error-color': p.tint(p.red, 12, p.surface),
    '--affine-background-warning-color': p.tint(p.orange, 12, p.surface),
    '--affine-background-success-color': p.tint(p.green, 12, p.surface),
    '--affine-background-processing-color': p.tint(p.accent, 12, p.surface),
    '--affine-hover-color': p.tint(p.ink, 5),
    '--affine-hover-color-filled': p.tint(p.ink, 8, p.surface),
    '--affine-icon-hover-background': p.tint(p.ink, 5),
  }
}

function contentVariables(p: Palette): Record<string, string> {
  return {
    '--affine-text-primary-color': p.ink,
    '--affine-text-secondary': p.inkSoft,
    '--affine-text-secondary-color': p.inkSoft,
    '--affine-text-disable-color': p.inkGhost,
    '--affine-text-emphasis-color': p.accent,
    '--affine-text-highlight': p.tint(p.accent, 25),
    '--affine-placeholder-color': p.inkGhost,
    '--affine-quote-color': p.edge,
    '--affine-link-color': p.accent,
    '--affine-icon-color': p.inkSoft,
    '--affine-icon-secondary': p.inkFaint,
    '--affine-icon-hover-color': p.ink,
    '--affine-primary-color': p.accent,
    '--affine-primary-color-04': p.tint(p.accent, 4),
    '--affine-brand-color': p.accent,
    '--affine-secondary': p.tint(p.ink, 8, p.surface),
    '--affine-secondary-color': p.tint(p.ink, 8, p.surface),
    '--affine-tertiary-color': p.tint(p.ink, 5, p.surface),
    '--affine-border-color': p.edge,
    '--affine-divider-color': p.line,
    '--affine-edgeless-grid-color': p.tint(p.ink, 14),
    '--affine-success-color': p.green,
    '--affine-warning-color': p.orange,
    '--affine-error-color': p.red,
    '--affine-processing-color': p.accent,
    '--affine-tooltip': '#26262b',
  }
}

const SHADOW = {
  low: '0 1px 2px #00000014',
  medium: '0 4px 12px #0000001f',
  high: '0 8px 24px #00000029',
}

function depthVariables(): Record<string, string> {
  return {
    '--affine-shadow-1': SHADOW.low,
    '--affine-shadow-2': SHADOW.medium,
    '--affine-shadow-3': SHADOW.high,
    '--affine-button-shadow': SHADOW.low,
    '--affine-active-shadow': SHADOW.medium,
    '--affine-menu-shadow': SHADOW.high,
    '--affine-popover-shadow': SHADOW.high,
    '--affine-overlay-shadow': SHADOW.high,
    '--affine-overlay-panel-shadow': SHADOW.high,
    '--affine-toolbar-shadow': SHADOW.medium,
    '--affine-float-button-shadow': SHADOW.medium,
    '--affine-note-shadow-box': SHADOW.low,
    '--affine-note-shadow-film': SHADOW.medium,
    '--affine-note-shadow-float': SHADOW.high,
    '--affine-note-shadow-paper': SHADOW.medium,
    '--affine-note-shadow-sticker': SHADOW.low,
    '--affine-z-index-modal': '1000',
    '--affine-z-index-popover': '1000',
    '--affine-popover-radius': '8px',
  }
}

/** Sizes follow the app's type steps, so the Text size setting moves the editor too. */
function typeVariables(): Record<string, string> {
  return {
    '--affine-font-family': 'var(--font-ui)',
    '--affine-font-sans-family': 'var(--font-ui)',
    '--affine-font-number-family': 'var(--font-ui)',
    '--affine-font-code-family': 'var(--font-code)',
    '--affine-font-h-1': 'var(--text-title1)',
    '--affine-font-h-2': 'var(--text-title2)',
    '--affine-font-h-3': 'var(--text-title3)',
    '--affine-font-h-4': 'var(--text-headline)',
    '--affine-font-h-5': 'var(--text-body)',
    '--affine-font-h-6': 'var(--text-footnote)',
    '--affine-font-base': 'var(--text-body)',
    '--affine-font-sm': 'var(--text-footnote)',
    '--affine-font-xs': 'var(--text-caption2)',
    '--affine-line-height': 'calc(1em + 8px)',
    '--affine-paragraph-space': '4px',
    '--affine-paragraph-margin': '8px',
    '--affine-list-margin': '0px',
    '--affine-editor-width': '720px',
    '--affine-editor-side-padding': '24px',
    '--affine-editor-bottom-padding': '80px',
    '--affine-editor-mode': 'page',
    '--affine-theme-mode': 'light',
    '--affine-scale': '1',
    '--affine-data-view-cell-text-size': 'var(--text-body)',
    '--affine-data-view-cell-text-line-height': '1.5',
    '--affine-tag': 'var(--font-ui)',
  }
}

export function affineVariables(p: Palette): Record<string, string> {
  return {
    ...hueVariables(p),
    ...inkVariables(p),
    ...surfaceVariables(p),
    ...contentVariables(p),
    ...depthVariables(),
    ...typeVariables(),
  }
}
