/**
 * The entry the editor imports as its theme: the same exported names, our own values from the app's design tokens.
 * The build evaluates it too (the editor's style files run at build time), so it must not touch the DOM.
 */
import { darkPalette, lightPalette, stylePalette, type Palette } from './palette'
import { affineVariables } from './variables'
import { themeToVar } from './v2'
import { v2Values } from './variables-v2'

export type AffineCssVariables = Record<string, string>
export type AffineTheme = Record<string, string>

export const baseTheme = { fontSansFamily: 'var(--font-ui)', fontNumberFamily: 'var(--font-ui)', fontCodeFamily: 'var(--font-code)' }

/** `textPrimaryColor` is `--affine-text-primary-color`; `black10` is `--affine-black-10`. */
const toVariable = (name: string): string =>
  name.startsWith('--')
    ? name
    : `--affine-${name.replace(/([a-z0-9])([A-Z])|([a-zA-Z])(?=[0-9])/g, (_, low, up, letter) => (letter ? `${letter}-` : `${low}-${up}`)).toLowerCase()}`

export const cssVar = (name: string, fallback?: string): string =>
  `var(${toVariable(name)}${fallback ? `, ${fallback}` : ''})`

/** Every variable of both sets, by its CSS name. */
export function allVariables(palette: Palette): Record<string, string> {
  const second = Object.entries(v2Values(palette)).map(([key, value]) => [themeToVar(key), value])
  return { ...affineVariables(palette), ...Object.fromEntries(second) }
}

export const combinedLightCssVariables: AffineCssVariables = allVariables(lightPalette)

export const combinedDarkCssVariables: AffineCssVariables = allVariables(darkPalette)

/**
 * The variables as a stylesheet. It names the app's tokens, which already differ between light and dark, so one
 * block serves both. It is written for the root, as the package's is, and on its way into the page that comes to mean
 * the editor's element and whatever it puts elsewhere, such as its menus on the body (`../styles`).
 */
export function themeStyleSheet(): string {
  const declarations = Object.entries(allVariables(stylePalette)).map(([name, value]) => `  ${name}: ${value};`)
  return `:root, [data-theme] {\n${declarations.join('\n')}\n}\n[data-theme="dark"] {\n  --affine-theme-mode: dark;\n}\n`
}
