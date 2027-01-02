/** What a browser does for a page in the dashboard that a frame has to do by hand: the look, links and keys. */
import { matchesKeyStroke } from '@/lib/commands/keys'
import type { FrameKeys, FrameLook, FromFrame } from '../protocol'
import type { FrameLink } from './link'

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

const schemeOf = (href: string) => /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase()

/**
 * What a link asks of the dashboard. Followed by the frame itself it would replace the app with another document, or do
 * nothing at all. `page` is the dashboard address the app is at, which a relative link is read against, as a browser would.
 */
function linkMessage(href: string, saves: boolean, page: string): FromFrame | null {
  const scheme = schemeOf(href)
  if (saves || scheme === 'blob' || scheme === 'data') return { type: 'cannot', what: 'save', address: '' }
  if (scheme === 'http' || scheme === 'https') return { type: 'open', url: href }
  if (href.startsWith('//')) return { type: 'open', url: `https:${href}` }
  if (!scheme) {
    const to = new URL(href, `http://dashboard.invalid${page}`)
    return { type: 'navigate', path: `${to.pathname}${to.search}${to.hash}` }
  }
  return scheme === 'javascript' ? null : { type: 'cannot', what: 'open', address: href }
}

function follow(link: FrameLink, anchor: Element, page: string): void {
  const message = linkMessage(anchor.getAttribute('href')!, anchor.hasAttribute('download'), page)
  if (message) link.send(message)
}

function followClick(link: FrameLink, event: MouseEvent, page: string): void {
  if (event.defaultPrevented) return
  const anchor = (event.target as Element | null)?.closest?.('a[href]')
  const href = anchor?.getAttribute('href')
  if (!anchor || !href || href.startsWith('#')) return
  event.preventDefault()
  follow(link, anchor, page)
}

/** `a.click()` on a link that is in no page, the usual way to save a file, raises no event the document hears. */
function followDetachedClicks(link: FrameLink, page: () => string): void {
  const click = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.isConnected || !this.hasAttribute('href')) return click.call(this)
    follow(link, this, page())
  }
}

/** A key that is the dashboard's goes to it, and the browser does nothing of its own with it, as in the dashboard. */
function forwardKey(link: FrameLink, event: KeyboardEvent, { strokes, platform }: FrameKeys): void {
  if (event.defaultPrevented || !strokes.some((stroke) => matchesKeyStroke(event, stroke, platform))) return
  event.preventDefault()
  const { key, code, ctrlKey, metaKey, shiftKey, altKey } = event
  link.send({ type: 'key', key, code, ctrlKey, metaKey, shiftKey, altKey })
}

/** Follows what has the focus in here, which the frame loses when the dashboard takes the focus back; returns what puts it back. */
export function followFocus(): (since?: number) => void {
  let last: HTMLElement | null = null
  /** What last lost it in here, for whatever reason, and when. */
  let lost: { element: HTMLElement | null; at: number } = { element: null, at: -Infinity }
  document.addEventListener('focusin', (event) => {
    last = event.target instanceof HTMLElement ? event.target : null
  }, true)
  // Left for nothing else in here, it is not to have it back. Nor is it then the whole frame that loses the focus, which its window
  // says at once after the field does.
  let forget: ReturnType<typeof setTimeout> | undefined
  document.addEventListener('focusout', () => {
    lost = { element: last, at: Date.now() }
    forget = setTimeout(() => {
      if (document.activeElement !== last) last = null
    })
  }, true)
  window.addEventListener('blur', () => {
    clearTimeout(forget)
    // To a frame in here, perhaps, which no other event says.
    setTimeout(() => {
      if (document.activeElement instanceof HTMLIFrameElement) last = document.activeElement
    })
  })
  return (since) => {
    // The dashboard took it, and nobody left it: this may be heard after the frame has the keyboard again, and has forgotten.
    if (lost.at >= (since ?? Infinity)) last ??= lost.element
    // A frame is still the active element when the keyboard comes back to this page, and is not given it again as it is.
    if (last instanceof HTMLIFrameElement && document.activeElement === last) last.blur()
    // Not if the app has moved it since.
    if (last?.isConnected && (!document.activeElement || document.activeElement === document.body)) last.focus({ preventScroll: true })
  }
}

export function joinDashboard(link: FrameLink, page: () => string, keys: () => FrameKeys): void {
  document.addEventListener('click', (event) => followClick(link, event, page()))
  followDetachedClicks(link, page)
  window.addEventListener('keydown', (event) => forwardKey(link, event, keys()))
  let down: PointerEvent | null = null
  document.addEventListener('pointerdown', (event) => {
    down = event
  }, true)
  // A press whose `pointerdown` was prevented has no mouse events. Android's web view forgets that when the focus leaves the
  // frame during the press, as it does when the dashboard takes it back, and the press would then move the focus itself.
  for (const type of ['mousedown', 'mouseup'] as const) {
    window.addEventListener(type, (event) => {
      if (!down?.defaultPrevented) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, true)
  }
}
