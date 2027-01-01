/** What a browser does for a page in the dashboard that a frame has to do by hand: the look, links and keys. */
import type { FrameLook, FromFrame } from '../protocol'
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

const notice = (title: string, description: string): FromFrame => ({ type: 'notify', notice: { title, description, level: 'info' } })

const schemeOf = (href: string) => /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase()

/**
 * What a link asks of the dashboard. Followed by the frame itself it would replace the app with another document, or do
 * nothing at all. `page` is the dashboard address the app is at, which a relative link is read against, as a browser would.
 */
function linkMessage(href: string, saves: boolean, page: string): FromFrame | null {
  const scheme = schemeOf(href)
  if (saves || scheme === 'blob' || scheme === 'data') return notice('The installed app can\u2019t save a file from an app', 'Open the app in a browser to download it.')
  if (scheme === 'http' || scheme === 'https') return { type: 'open', url: href }
  if (href.startsWith('//')) return { type: 'open', url: `https:${href}` }
  if (!scheme) {
    const to = new URL(href, `http://dashboard.invalid${page}`)
    return { type: 'navigate', path: `${to.pathname}${to.search}${to.hash}` }
  }
  return scheme === 'javascript' ? null : notice('Only web links open from an app in the installed app', href)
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

function forwardKey(link: FrameLink, event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  const held = event.ctrlKey || event.metaKey
  if (!held && event.key !== 'F1') return
  if (held && !event.shiftKey && !event.altKey && TEXT_KEYS.has(event.key.toLowerCase())) return
  const { key, code, ctrlKey, metaKey, shiftKey, altKey } = event
  link.send({ type: 'key', key, code, ctrlKey, metaKey, shiftKey, altKey })
}

/** Follows what has the focus in here, which the frame loses when the dashboard takes the focus back; returns what puts it back. */
export function followFocus(): () => void {
  let last: HTMLElement | null = null
  document.addEventListener('focusin', (event) => {
    last = event.target instanceof HTMLElement ? event.target : null
  }, true)
  // Left for nothing else in here, it is not to have it back. Nor is it then the whole frame that loses the focus, which its window
  // says at once after the field does.
  let forget: ReturnType<typeof setTimeout> | undefined
  document.addEventListener('focusout', () => {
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
  return () => {
    // A frame is still the active element when the keyboard comes back to this page, and is not given it again as it is.
    if (last instanceof HTMLIFrameElement && document.activeElement === last) last.blur()
    // Not if the app has moved it since.
    if (last?.isConnected && (!document.activeElement || document.activeElement === document.body)) last.focus({ preventScroll: true })
  }
}

export function joinDashboard(link: FrameLink, page: () => string): void {
  document.addEventListener('click', (event) => followClick(link, event, page()))
  followDetachedClicks(link, page)
  window.addEventListener('keydown', (event) => forwardKey(link, event))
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
