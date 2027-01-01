/**
 * The few colours and faces everything in the editor is made from, named after the app's design tokens.
 *
 * There are two kinds of value. The stylesheet points at the tokens themselves, so the editor follows the app's
 * theme and accent. The canvas is painted by script, which needs plain colours and stores some of them in the
 * document, so it gets a light and a dark set of hex values that mirror those tokens.
 */

export interface Palette {
  /** --bg-secondary: the panel a note sits on. */
  surface: string
  /** --bg-tertiary: a well inside it. */
  sunken: string
  /** --bg: the canvas behind the panels. */
  ground: string
  /** --material-thick: menus and popovers. */
  raised: string
  ink: string
  inkSoft: string
  inkFaint: string
  inkGhost: string
  /** --separator */
  line: string
  /** --separator-opaque */
  edge: string
  accent: string
  onAccent: string
  red: string
  orange: string
  yellow: string
  green: string
  teal: string
  blue: string
  purple: string
  magenta: string
  grey: string
  /** `color` at `percent`, laid over `over`. */
  tint(color: string, percent: number, over?: string): string
}

export const stylePalette: Palette = {
  surface: 'var(--bg-secondary)',
  sunken: 'var(--bg-tertiary)',
  ground: 'var(--bg)',
  raised: 'var(--material-thick)',
  ink: 'var(--text-primary)',
  inkSoft: 'var(--text-secondary)',
  inkFaint: 'var(--text-tertiary)',
  inkGhost: 'var(--text-quaternary)',
  line: 'var(--separator)',
  edge: 'var(--separator-opaque)',
  accent: 'var(--accent)',
  onAccent: 'var(--accent-contrast)',
  red: 'var(--danger)',
  orange: 'var(--viz-series-2)',
  yellow: 'var(--viz-series-4)',
  green: 'var(--viz-series-6)',
  teal: 'var(--viz-series-3)',
  blue: 'var(--viz-series-1)',
  purple: 'var(--viz-series-7)',
  magenta: 'var(--viz-series-5)',
  grey: 'var(--viz-other)',
  tint: (color, percent, over = 'transparent') => `color-mix(in oklab, ${color} ${percent}%, ${over})`,
}

const hexByte = (value: number) => Math.round(value).toString(16).padStart(2, '0')
const bytes = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16))

/** `tint` for plain `#rrggbb` colours. Over nothing, the share becomes the alpha channel. */
function mixHex(color: string, percent: number, over = 'transparent'): string {
  if (over === 'transparent') return `${color}${hexByte((percent / 100) * 255)}`
  const under = bytes(over)
  return `#${bytes(color).map((byte, i) => hexByte(under[i] + (byte - under[i]) * (percent / 100))).join('')}`
}

export const lightPalette: Palette = {
  surface: '#ffffff',
  sunken: '#efeff0',
  ground: '#f5f5f5',
  raised: '#ffffff',
  ink: '#18181b',
  inkSoft: '#4b4b52',
  inkFaint: '#5f5f67',
  inkGhost: '#6c6c73',
  line: '#e4e4e7',
  edge: '#dedee0',
  accent: '#0069d0',
  onAccent: '#fcfcfc',
  red: '#e5342f',
  orange: '#f47230',
  yellow: '#f2a600',
  green: '#008a17',
  teal: '#00b894',
  blue: '#257de0',
  purple: '#6a4ce2',
  magenta: '#ee7fac',
  grey: '#6b6b6b',
  tint: mixHex,
}

export const darkPalette: Palette = {
  surface: '#18181b',
  sunken: '#232326',
  ground: '#060607',
  raised: '#18181b',
  ink: '#fcfcfc',
  inkSoft: '#c4c4c9',
  inkFaint: '#a1a1aa',
  inkGhost: '#97979f',
  line: '#29292e',
  edge: '#2e2e32',
  accent: '#2a93ff',
  onAccent: '#18181b',
  red: '#db3b3e',
  orange: '#e76624',
  yellow: '#d28e05',
  green: '#0aac23',
  teal: '#00a888',
  blue: '#338ced',
  purple: '#9887ef',
  magenta: '#e24d8b',
  grey: '#b8b8bd',
  tint: mixHex,
}
