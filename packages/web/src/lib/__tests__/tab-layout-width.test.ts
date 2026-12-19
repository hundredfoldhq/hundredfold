import { readFileSync } from 'node:fs'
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
  let css = ''
  const block = (name: string) => css.split('\n\n').join('\n').split(/\n(?= {2}\.)/).find((rule) => rule.includes(`.${name}\\:flex`)) ?? ''
  beforeAll(async () => {
    const globals = readFileSync(path.resolve(__dirname, '../../routes/globals.css'), 'utf8')
    const variants = globals.slice(globals.indexOf('@custom-variant max-lg'), globals.indexOf('@theme inline'))
    const { build } = await compile(`@layer utilities { @tailwind utilities; }\n${variants}`)
    css = build(['max-lg', 'max-md', 'max-sm', 'sm', 'md', 'lg', 'xl', '2xl'].map((name) => `${name}:flex`))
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

  it('keeps Tailwind\'s order, so the closer step wins where two apply', () => {
    const order = ['max-lg', 'max-md', 'max-sm', 'sm', 'md', 'lg', 'xl', '2xl']
    const found = [...css.matchAll(/\.((?:max-)?(?:sm|md|lg|xl)|\\32 xl)\\:flex/g)].map((match) => (match[1].endsWith('xl') && match[1] !== 'xl' ? '2xl' : match[1]))
    expect(found).toEqual(order)
  })

  it('agrees with the width in script', () => {
    expect(TAB_LAYOUT_MIN_WIDTH).toBe(64 * 16)
  })
})
