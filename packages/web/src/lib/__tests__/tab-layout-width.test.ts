import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { compile } from 'tailwindcss'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { fakeWindow, installBridge, removeBridge } from '@/components/shell/window-chrome/__tests__/bridge'
import { DESKTOP_APP_TAB_LAYOUT_MIN_WIDTH, TAB_LAYOUT_MIN_WIDTH, isTabLayoutWidth } from '../tab-layout-width'
import { isPhone } from '@/routes/settings/calendar/is-phone'

describe('where the phone layout ends', () => {
  afterEach(removeBridge)

  it('is 1024px in a browser, so a tablet held upright keeps the phone layout', () => {
    removeBridge()
    expect([700, 701, 820, 1023].map(isTabLayoutWidth)).toEqual([false, false, false, false])
    expect(isTabLayoutWidth(1024)).toBe(true)
  })

  it.each(['linux', 'windows', 'macos'] as const)('is 701px in the %s app, which keeps its panes down to a phone\'s width', (platform) => {
    installBridge(platform, fakeWindow().controls)
    expect([390, 700].map(isTabLayoutWidth)).toEqual([false, false])
    expect([701, 768, 1023, 1440].map(isTabLayoutWidth)).toEqual([true, true, true, true])
  })

  it('stays 1024px in the phone apps', () => {
    installBridge('android', fakeWindow().controls)
    expect(isTabLayoutWidth(1023)).toBe(false)
  })

  it('moves the width Settings opens sheets at with it', () => {
    const asked: string[] = []
    const real = window.matchMedia
    window.matchMedia = ((query: string) => { asked.push(query); return { matches: false } }) as unknown as typeof window.matchMedia
    try {
      removeBridge()
      isPhone()
      installBridge('linux', fakeWindow().controls)
      isPhone()
    } finally {
      window.matchMedia = real
    }
    expect(asked).toEqual(['(max-width: 767px)', '(max-width: 700px)'])
  })
})

// The stylesheet's half of the same rule: the variants globals.css declares, compiled by Tailwind itself.
describe('the md and lg variants', () => {
  const IN_APP = ':where([data-window-chrome] *)'
  const ORDER = ['max-[480px]', 'sm', 'md', 'lg', 'xl', '2xl', '@md', 'pointer-coarse', 'max-lg', 'max-md', 'max-sm']
  let css = ''
  const block = (name: string) => css.split('\n\n').join('\n').split(/\n(?= {2}\.)/).find((rule) => rule.includes(`.${name}\\:flex`)) ?? ''
  beforeAll(async () => {
    const globals = readFileSync(path.resolve(__dirname, '../../routes/globals.css'), 'utf8')
    const variants = globals.slice(globals.indexOf('@custom-variant max-lg'), globals.indexOf('@theme inline'))
    // With Tailwind's theme, as the app's stylesheet has it: the theme's breakpoints are what give sm to 2xl their place.
    const theme = readFileSync(createRequire(import.meta.url).resolve('tailwindcss/theme.css'), 'utf8')
    const { build } = await compile(`${theme}\n@layer utilities { @tailwind utilities; }\n${variants}`)
    css = build([...ORDER].reverse().map((name) => `${name}:flex`))
  })

  it.each([['md', '48rem'], ['lg', '64rem']])('%s starts at %s in a browser and at 701px in the desktop app', (name, width) => {
    expect(block(name)).toContain(`@media (width >= ${width})`)
    expect(block(name)).toContain(`@media (width >= ${DESKTOP_APP_TAB_LAYOUT_MIN_WIDTH}px) and (width < ${width})`)
    expect(block(name)).toContain(`&${IN_APP}`)
  })

  it.each([['max-md', '48rem'], ['max-lg', '64rem']])('%s is its opposite: up to %s in a browser, to 701px in the desktop app', (name, width) => {
    expect(block(name)).toContain(`@media (width < ${DESKTOP_APP_TAB_LAYOUT_MIN_WIDTH}px)`)
    expect(block(name)).toContain(`@media (width >= ${DESKTOP_APP_TAB_LAYOUT_MIN_WIDTH}px) and (width < ${width})`)
    expect(block(name)).toContain(`&:not(${IN_APP})`)
  })

  it('sorts the max- steps after every built-in variant, so they win where two apply', () => {
    const found = [...css.matchAll(/^ {2}\.(\S.*?)\\:flex/gm)].map((match) => match[1].replace(/\\32 /, '2').replace(/\\/g, ''))
    expect(found).toEqual(ORDER)
  })

  it('agrees with the width in script', () => {
    expect(TAB_LAYOUT_MIN_WIDTH).toBe(64 * 16)
  })
})
