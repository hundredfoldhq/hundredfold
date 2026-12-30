/** A value for every key of the editor's second set of names (`layer/background/primary` and the like). */
import type { Palette } from './palette'

const HUES = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey', 'magenta'] as const

const under = <T extends string>(prefix: string, names: readonly T[], value: (name: T) => string) =>
  Object.fromEntries(names.map((name) => [`${prefix}/${name}`, value(name)]))

/** Canvas swatches. Each key is read once per theme, and a shape keeps the pair it was made with. */
function canvasColours(p: Palette): Record<string, string> {
  const hues = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'magenta'] as const
  // A shape's label is black in both themes, so its fill is laid over white and stays light in the dark one too.
  const fill = (hue: (typeof HUES)[number], percent: number) => p.tint(p[hue], percent, '#ffffff')
  return {
    ...Object.fromEntries(hues.map((hue) => [`edgeless/palette/heavy/${hue}`, p[hue]])),
    ...Object.fromEntries([...hues, 'grey' as const].map((hue) => [`edgeless/palette/medium/${hue}Medium`, fill(hue, 60)])),
    ...Object.fromEntries([...hues, 'grey' as const].map((hue) => [`edgeless/palette/light/${hue}Light`, fill(hue, 25)])),
    // A card's text follows the theme, so its ground does too.
    ...under('edgeless/note', hues, (hue) => p.tint(p[hue], 18, p.surface)),
    'edgeless/note/white': p.surface,
    'edgeless/palette/black': p.ink,
    'edgeless/palette/white': p.surface,
    'edgeless/frame/background/white': p.surface,
    'edgeless/frame/border/default': p.edge,
    'edgeless/frame/border/active': p.accent,
    'edgeless/lock/locked': p.inkFaint,
    'edgeless/selection/selectionMarqueeBackground': p.tint(p.accent, 10),
    'edgeless/selection/selectionMarqueeBorder': p.accent,
  }
}

function textColours(p: Palette): Record<string, string> {
  return {
    ...under('text/highlight/fg', HUES, (hue) => p[hue]),
    ...under('text/highlight/bg', HUES, (hue) => p.tint(p[hue], 28)),
    ...under('chip/label', HUES, (hue) => p.tint(p[hue], 22, p.surface)),
    'chip/label/white': p.surface,
    'chip/label/text': p.ink,
    'text/primary': p.ink,
    'text/secondary': p.inkSoft,
    'text/disable': p.inkGhost,
    'text/emphasis': p.accent,
    'text/placeholder': p.inkGhost,
    'icon/primary': p.inkSoft,
    'icon/secondary': p.inkFaint,
    'icon/tertiary': p.inkGhost,
    'icon/disable': p.inkGhost,
    'icon/activated': p.accent,
    'status/error': p.red,
  }
}

function surfaceColours(p: Palette): Record<string, string> {
  return {
    'layer/background/primary': p.surface,
    'layer/background/secondary': p.sunken,
    'layer/background/tertiary': p.tint(p.ink, 5, p.surface),
    'layer/background/overlayPanel': p.raised,
    'layer/background/hoverOverlay': p.tint(p.ink, 5),
    'layer/background/linkedDocOnEdgeless': p.surface,
    'layer/insideBorder/border': p.line,
    'layer/insideBorder/primaryBorder': p.accent,
    'layer/insideBorder/blackBorder': p.edge,
    'layer/white': p.surface,
    'layer/pureWhite': '#ffffff',
    'slashMenu/background': p.raised,
    'segment/background': p.sunken,
    'segment/button': p.surface,
    'skeleton/skeleton': p.tint(p.ink, 8),
    'loading/foreground': p.inkFaint,
    'loading/background': p.tint(p.ink, 10),
    'loading/imageLoadingBackground': p.sunken,
    'loading/imageLoadingLayer': p.tint(p.surface, 80),
    'tooltips/background': '#26262b',
    'tooltips/foreground': '#fcfcfc',
    'block/callout/background/grey': p.sunken,
    'block/footnote/numberBg': p.tint(p.ink, 8),
    'block/footnote/numberBgHover': p.tint(p.accent, 15),
  }
}

function controlColours(p: Palette): Record<string, string> {
  return {
    'button/primary': p.accent,
    'button/secondary': p.tint(p.ink, 8, p.surface),
    'button/disable': p.tint(p.accent, 40, p.surface),
    'button/pureWhiteText': '#ffffff',
    'button/innerBlackBorder': p.tint(p.ink, 8),
    'button/iconButtonSolid': p.surface,
    'button/grabber/default': p.edge,
    'input/background': p.surface,
    'input/border/default': p.edge,
    'input/border/active': p.accent,
    'toggle/background': p.accent,
    'toggle/backgroundOff': p.tint(p.ink, 15, p.surface),
    'toggle/foreground': '#ffffff',
    'database/border': p.line,
    'database/textSecondary': p.inkSoft,
    'table/border': p.edge,
    'table/indicator/activated': p.accent,
    'table/indicator/drag': p.accent,
    'table/indicator/pointerActive': p.onAccent,
    'table/headerBackground/default': p.sunken,
    ...under('table/headerBackground', ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey'], (hue) =>
      p.tint(p[hue], 14, p.surface),
    ),
  }
}

export function v2Values(p: Palette): Record<string, string> {
  return { ...canvasColours(p), ...textColours(p), ...surfaceColours(p), ...controlColours(p) }
}
