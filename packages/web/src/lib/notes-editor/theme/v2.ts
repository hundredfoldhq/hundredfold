/** The `/v2` entry the editor imports: its second set of names, under our values. */
import { darkPalette, lightPalette, stylePalette } from './palette'
import { v2Values } from './variables-v2'

export type AffineThemeKeyV2 = string

export const themeToVar = (key: AffineThemeKeyV2): string => `--affine-v2-${key.replaceAll('/', '-')}`

const reference = (key: AffineThemeKeyV2, fallback?: string): string =>
  `var(${themeToVar(key)}${fallback ? `, ${fallback}` : ''})`

/** The editor writes both `cssVarV2('icon/primary')` and `cssVarV2.icon.primary`. */
interface Tree {
  [part: string]: Tree & string
}

function withPaths(keys: string[]) {
  const root = reference as typeof reference & Tree
  const tree = root as unknown as Record<string, unknown>
  for (const key of keys) {
    const parts = key.split('/')
    const leaf = parts.pop()!
    let node = tree
    for (const part of parts) node = (node[part] ??= {}) as Record<string, unknown>
    node[leaf] = reference(key)
  }
  return root
}

export const cssVarV2 = withPaths(Object.keys(v2Values(stylePalette)))

export const lightThemeV2: Record<AffineThemeKeyV2, string> = v2Values(lightPalette)

export const darkThemeV2: Record<AffineThemeKeyV2, string> = v2Values(darkPalette)
