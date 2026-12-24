/** What a browser does for a page in the dashboard that a frame has to do by hand: the look, links and keys. */
import type { FrameLook } from '../protocol'
import type { FrameLink } from './link'

const TEXT_KEYS = new Set(['a', 'c', 'v', 'x', 'y', 'z'])

let linked: HTMLElement[] = []

export function applyLook(look: FrameLook): void {
  const root = document.documentElement
  for (const attribute of [...root.attributes]) root.removeAttribute(attribute.name)
  for (const [name, value] of look.attributes) root.setAttribute(name, value)
  document.body.className = look.bodyClass
  // A stylesheet already here is left alone: taking it out would draw the page bare until it was read again.
  const key = (element: HTMLElement) => (element as HTMLLinkElement).href || element.textContent || ''
  const wanted = [
    ...look.sheets.map((href) => Object.assign(document.createElement('link'), { rel: 'stylesheet', href })),
    ...look.css.map((text) => Object.assign(document.createElement('style'), { textContent: text })),
  ]
  const kept = new Map(linked.map((element) => [key(element), element]))
  linked = wanted.map((element) => kept.get(key(element)) ?? document.head.appendChild(element))
  for (const element of kept.values()) if (!linked.includes(element)) element.remove()
}

function followLink(link: FrameLink, event: MouseEvent): void {
  if (event.defaultPrevented) return
  const anchor = (event.target as Element | null)?.closest?.('a[href]')
  const href = anchor?.getAttribute('href')
  if (!href || href.startsWith('#')) return
  // Followed here it would replace the app with another document.
  event.preventDefault()
  if (href.startsWith('/') && !href.startsWith('//')) link.send({ type: 'navigate', path: href })
  else if (/^https?:/i.test(href)) link.send({ type: 'open', url: href })
}

function forwardKey(link: FrameLink, event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  const held = event.ctrlKey || event.metaKey
  if (!held && event.key !== 'F1') return
  if (held && !event.shiftKey && !event.altKey && TEXT_KEYS.has(event.key.toLowerCase())) return
  const { key, code, ctrlKey, metaKey, shiftKey, altKey } = event
  link.send({ type: 'key', key, code, ctrlKey, metaKey, shiftKey, altKey })
}

export function joinDashboard(link: FrameLink): void {
  document.addEventListener('click', (event) => followLink(link, event))
  window.addEventListener('keydown', (event) => forwardKey(link, event))
  document.addEventListener('pointerdown', () => link.send({ type: 'pointer' }), true)
}
