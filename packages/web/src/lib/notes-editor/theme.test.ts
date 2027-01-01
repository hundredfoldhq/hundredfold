/**
 * The theme stands in for a package the editor imports, so it must answer to every name the editor asks for. The
 * names are read from the installed editor's own sources, so a new version that asks for more fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { allVariables, combinedDarkCssVariables, combinedLightCssVariables, cssVar, themeStyleSheet } from './theme'
import { stylePalette } from './theme/palette'
import { cssVarV2, darkThemeV2, lightThemeV2, themeToVar } from './theme/v2'

/** `@blocksuite/affine` and every `@blocksuite/*` package it depends on, each found beside its dependent. */
function editorSources(): string[] {
  const seen = new Map<string, string>()
  const queue = [fs.realpathSync(path.resolve(__dirname, '../../../node_modules/@blocksuite/affine'))]
  for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name: string; dependencies?: Record<string, string> }
    if (seen.has(manifest.name)) continue
    seen.set(manifest.name, dir)
    const beside = dir.slice(0, dir.lastIndexOf(`${path.sep}@blocksuite${path.sep}`))
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (name.startsWith('@blocksuite/')) queue.push(fs.realpathSync(path.join(beside, name)))
    }
  }
  const files = [...seen.values()].flatMap((dir) =>
    (fs.readdirSync(path.join(dir, 'src'), { recursive: true }) as string[])
      .filter((file) => file.endsWith('.ts') && !file.includes('__tests__'))
      .map((file) => path.join(dir, 'src', file)),
  )
  return files.map((file) => fs.readFileSync(file, 'utf8'))
}

const sources = editorSources()

function asked(pattern: RegExp, name: (match: RegExpMatchArray) => string = (match) => match[1]): string[] {
  return [...new Set(sources.flatMap((source) => [...source.matchAll(pattern)].map(name)))].sort()
}

describe('the notes editor theme', () => {
  const styled = allVariables(stylePalette)

  it('defines every --affine- variable the editor names, in the stylesheet and for the canvas', () => {
    const names = asked(/(--affine-[A-Za-z0-9-]*[A-Za-z0-9])(?![A-Za-z0-9-]|\$\{)/g)
    expect(names.length).toBeGreaterThan(100)
    for (const table of [styled, combinedLightCssVariables, combinedDarkCssVariables]) {
      expect(names.filter((name) => !(name in table))).toEqual([])
    }
  })

  it('defines every name asked for through cssVar', () => {
    const names = asked(/(?:cssVar|unsafeCSSVar)\(\s*['"]([^'"]+)['"]/g)
    expect(names.filter((name) => !(cssVar(name).slice(4, -1) in styled))).toEqual([])
  })

  it('defines every key of the second set, as a call, a path and a value', () => {
    const calls = asked(/(?:cssVarV2|themeToVar|getColorByKey|unsafeCSSVarV2)\(\s*['"]([^'"]+)['"]/g)
    const paths = asked(/cssVarV2((?:\.[A-Za-z0-9_]+)+)/g, (match) => match[1].slice(1).replaceAll('.', '/'))
    expect(calls.filter((key) => !(key in lightThemeV2) || !(key in darkThemeV2))).toEqual([])
    // A path may stop at a group, when the source goes on with the next part on another line.
    const groups = (key: string) => Object.keys(lightThemeV2).some((known) => known === key || known.startsWith(`${key}/`))
    expect(paths.filter((key) => !groups(key))).toEqual([])
    expect(cssVarV2.layer.background.primary).toBe(`var(${themeToVar('layer/background/primary')})`)
    expect(cssVarV2('icon/primary', '#000')).toBe('var(--affine-v2-icon-primary, #000)')
  })

  it('names the colours the text highlighter builds', () => {
    for (const hue of ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey']) {
      expect(styled).toHaveProperty([`--affine-text-highlight-${hue}`])
      expect(styled).toHaveProperty([`--affine-text-highlight-foreground-${hue}`])
      expect(lightThemeV2).toHaveProperty([`text/highlight/fg/${hue}`])
      expect(lightThemeV2).toHaveProperty([`text/highlight/bg/${hue}`])
    }
  })

  it('gives the canvas plain colours, which a drawing surface can paint', () => {
    for (const table of [lightThemeV2, darkThemeV2]) {
      expect(Object.entries(table).filter(([, value]) => !/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(value))).toEqual([])
    }
  })

  it('points the stylesheet at the app tokens', () => {
    const sheet = themeStyleSheet()
    expect(sheet).toContain('--affine-background-primary-color: var(--bg-secondary);')
    expect(sheet).toContain('--affine-primary-color: var(--accent);')
    expect(sheet).not.toContain('undefined')
  })
})
