// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appRow, FakeImage } from './fixtures'

const file = vi.hoisted(() => ({ status: 200, body: '', fetched: [] as string[] }))

vi.mock('@/lib/auth', () => ({
  authFetch: async (url: string) => {
    file.fetched.push(url)
    return { ok: file.status === 200, status: file.status, text: async () => file.body }
  },
}))

import { appIconComponent, clearAppIcons, ensureAppIcon, refreshAppIcon } from '../app-icon'
import { setAppDirectory } from '../directory'
import { followsTheme, ICON_MAX_BYTES, iconImage } from '../icon-image'

const NS = 'xmlns="http://www.w3.org/2000/svg"'
const svg = (inner: string) => `<svg ${NS} viewBox="0 0 24 24">${inner}</svg>`
const THEMED = svg('<circle cx="12" cy="12" r="9" fill="currentColor"/>')
const PAINTED = svg('<circle cx="12" cy="12" r="9" fill="#e11d48"/>')
const dataUrl = (source: string) => `data:image/svg+xml,${encodeURIComponent(source)}`
const HOSTILE = (fill: string) => `<svg ${NS} viewBox="0 0 24 24" onload="alert(1)"><script>alert(1)</script><style>@import url(//evil.example/a.css);</style><image href="//evil.example/a.png"/><foreignObject><iframe src="//evil.example/"/></foreignObject><circle r="9" data-from-file="1" fill="${fill}"/></svg>`

const iconOf = (id: string, name?: string) => appIconComponent(appRow(id, { icon: { svg: true, name } }))
const drawn = (container: HTMLElement) => container.querySelector('[data-app-icon]')
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })

async function show(source: string, id: string, status = 200) {
  Object.assign(file, { body: source, status })
  const Icon = iconOf(id)
  const view = render(<Icon size={20} />)
  await settle()
  return { Icon, ...view }
}

beforeEach(() => {
  vi.stubGlobal('Image', FakeImage)
  file.fetched = []
})

afterEach(() => {
  cleanup()
  clearAppIcons()
  setAppDirectory([])
  vi.unstubAllGlobals()
})

describe('which way a file is drawn', () => {
  it.each([
    ['currentColor', THEMED],
    ['currentColor beside a fixed colour', svg('<path fill="#000" stroke="currentColor"/>')],
    ['no colour at all', svg('<path d="M0 0h1" fill-rule="evenodd" stroke-width="2" fill-opacity="0.5"/>')],
    ['only none', svg('<path fill="none" stroke="none" style="fill: none !important"/>')],
  ])('follows the theme with %s', (_what, source) => {
    expect(followsTheme(source)).toBe(true)
  })

  it.each([
    ['a fill', PAINTED],
    ['a stroke', svg('<path stroke="black"/>')],
    ['a style attribute', svg('<path style="fill:#000;stroke:none"/>')],
    ['a style element', svg('<style>.a{fill: red}</style><path class="a"/>')],
    ['gradient stops', svg('<stop stop-color="#fff"/>')],
    ['a paint reference', svg('<path fill="url(#g)"/>')],
  ])('keeps its own colours with %s', (_what, source) => {
    expect(followsTheme(source)).toBe(false)
  })
})

describe('what is not drawn', () => {
  it('refuses a file past the cap, counted in bytes', async () => {
    const wide = svg(`<title>${'é'.repeat(ICON_MAX_BYTES / 2)}</title>`)
    expect(wide.length).toBeLessThan(ICON_MAX_BYTES)
    expect(await iconImage(wide)).toBeNull()
    expect(await iconImage(THEMED)).not.toBeNull()
  })

  it.each([
    ['the browser cannot draw it', '<svg><not xml', 200],
    ['it is oversize', svg(`<title>${'a'.repeat(ICON_MAX_BYTES)}</title>`), 200],
    ['the gateway has none', THEMED, 404],
    ['it is empty', '', 200],
    ['its root has no width', `<svg ${NS} width="0" height="24"><path d="M0 0h1"/></svg>`, 200],
    ['its root has no height', `<svg ${NS} viewBox="0 0 24 24" height='0px'><path d="M0 0h1"/></svg>`, 200],
  ])('draws the fallback when %s', async (_what, source, status) => {
    const { container } = await show(source, `fallback-${source.length}-${status}`, status)
    expect(drawn(container)).toBeNull()
    expect(container.querySelector('svg')).not.toBeNull()
  })
})

describe('a file the browser loads', () => {
  it('is not drawn when the browser gives it no size', async () => {
    vi.stubGlobal('Image', class extends FakeImage { override naturalWidth = 0 })
    expect(await iconImage(THEMED)).toBeNull()
  })

  it('keeps a zero on a shape, a stroke or a viewBox origin', async () => {
    const source = `<svg ${NS} viewBox="0 0 24 24" stroke-width="0"><rect width="0" height="0" x="0"/></svg>`
    expect(await iconImage(source)).not.toBeNull()
  })

  it('becomes a URL that cannot end the CSS string around it', async () => {
    const source = svg(`<title>"') \\ );}\n a{}</title>`)
    const url = (await iconImage(source))!.url
    expect(url).not.toMatch(/["\\\n\r]/)
    expect(decodeURIComponent(url.slice(url.indexOf(',') + 1))).toBe(source)
  })
})

describe('the drawing', () => {
  it('masks a block of the current colour with a themed file', async () => {
    const { Icon, container } = await show(THEMED, 'themed')
    expect(drawn(container)!.tagName).toBe('SPAN')
    const html = renderToStaticMarkup(<Icon size={20} />)
    expect(html).toContain(`mask:url(&quot;${dataUrl(THEMED).replace(/'/g, '&#x27;')}&quot;) center / contain no-repeat`)
    expect(html).toContain('-webkit-mask:url(')
    expect(html).toContain('background-color:currentColor')
    expect(html).toContain('--app-icon-size:20px')
    expect(html).toContain('aria-hidden="true"')
  })

  it('shows a file with its own colours as an image that cannot be dragged', async () => {
    const { container } = await show(PAINTED, 'painted')
    const image = drawn(container)!
    expect(image.tagName).toBe('IMG')
    expect(image.getAttribute('src')).toBe(dataUrl(PAINTED))
    expect(image.getAttribute('alt')).toBe('')
    expect(image.getAttribute('draggable')).toBe('false')
  })

  it.each([['currentColor', 'themed'], ['#e11d48', 'painted']])('puts nothing from a hostile file in the document (%s)', async (fill, way) => {
    const { container } = await show(HOSTILE(fill), `hostile-${way}`)
    expect(drawn(container)).not.toBeNull()
    expect(document.querySelector('svg, script, style, image, foreignObject, iframe, [onload], [data-from-file]')).toBeNull()
    expect(container.querySelectorAll('*')).toHaveLength(1)
  })

  it('takes the caller\'s class, and lets it set the size', async () => {
    const { Icon, container, rerender } = await show(THEMED, 'sized')
    rerender(<Icon className="size-5 text-red-500" />)
    const classes = drawn(container)!.className
    expect(classes).toContain('size-5 text-red-500')
    expect(classes).not.toContain('w-[var(--app-icon-size)]')
    expect(classes).not.toContain('h-[var(--app-icon-size)]')
  })

  it('fetches once, and draws the new file when the app changes without a new component', async () => {
    const { Icon, container } = await show(THEMED, 'changing')
    act(() => ensureAppIcon('changing'))
    expect(file.fetched).toEqual(['/api/apps/changing/icon.svg'])
    file.body = PAINTED
    act(() => refreshAppIcon('changing'))
    await waitFor(() => expect(drawn(container)!.tagName).toBe('IMG'))
    expect(iconOf('changing')).toBe(Icon)
  })
})

describe('an app that is off', () => {
  const off = appRow('off', { enabled: false, icon: { svg: true, name: 'clock' } })
  const on = appRow('off', { icon: { svg: true, name: 'clock' } })

  it('draws its named icon and never asks for its file', async () => {
    Object.assign(file, { body: THEMED, status: 200 })
    const Icon = appIconComponent(off)
    const { container } = render(<Icon />)
    await settle()
    expect(file.fetched).toEqual([])
    expect(drawn(container)).toBeNull()
    expect(container.querySelector('svg')).not.toBeNull()
  })

  it('has its file dropped when it is turned off, and read afresh when it is on again', async () => {
    Object.assign(file, { body: THEMED, status: 200 })
    const On = appIconComponent(on)
    const view = render(<On />)
    await settle()
    expect(file.fetched).toHaveLength(1)

    setAppDirectory([off])
    act(() => refreshAppIcon('off'))
    const Off = appIconComponent(off)
    view.rerender(<Off />)
    await settle()
    expect(file.fetched).toHaveLength(1)
    expect(drawn(view.container)).toBeNull()

    file.body = PAINTED
    setAppDirectory([on])
    view.rerender(<On />)
    await waitFor(() => expect(drawn(view.container)!.tagName).toBe('IMG'))
    expect(file.fetched).toHaveLength(2)
  })
})
