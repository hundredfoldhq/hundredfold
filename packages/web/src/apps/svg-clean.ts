/**
 * Cleaning an app's `icon.svg` before the dashboard draws it inline (research R14).
 *
 * The gateway serves the file as bytes only. Everything that makes it safe to draw happens here, and it is built as a
 * rebuild rather than a filter: the file is parsed as XML, then a fresh tree is made from only the elements and
 * attributes on the lists below, so nothing the lists do not name can come through, whatever it is spelled like. The
 * result is a plain tree of tags and strings that `renderIcon` turns into React elements, so no markup string is ever
 * handed to `innerHTML`.
 *
 * A file that cannot be made safe is refused whole (the caller draws the fallback icon): a parse error, a DOCTYPE or
 * entity, more than 16 KB, a `url(...)` that is not a bare `url(#id)`, a script-like value in any attribute, or a
 * size past the element, depth and `use` caps. Dropping an element or an attribute the lists do not name is not a
 * refusal: the rest of the icon still draws.
 */
import { createElement, type ReactElement } from 'react'

/** The most bytes an icon may be; the gateway enforces the same cap. */
export const ICON_MAX_BYTES = 16 * 1024

const MAX_ELEMENTS = 200
const MAX_DEPTH = 12
const MAX_USES = 8
const MAX_TEXT = 200
const MAX_VALUE = 4096

const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK_NS = 'http://www.w3.org/1999/xlink'

const ELEMENTS: ReadonlySet<string> = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect', 'title', 'desc', 'defs', 'clipPath',
  'mask', 'linearGradient', 'radialGradient', 'stop', 'use',
])

/** Elements whose text content is kept. Every other element's text is dropped. */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set(['title', 'desc'])

/** Presentation and geometry attributes. `style`, `class`, `filter`, every `on*` and anything with a namespace are not here. */
const ATTRIBUTES: ReadonlySet<string> = new Set([
  'viewBox', 'preserveAspectRatio', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height',
  'points', 'transform', 'id', 'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'clip-path', 'mask', 'opacity', 'stroke',
  'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'color', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform',
  'spreadMethod', 'fx', 'fy', 'clipPathUnits', 'maskUnits', 'maskContentUnits', 'vector-effect',
])

/** The only attributes that may hold a reference, and then only to an id in the same file. */
const LOCAL_ID = /^#[A-Za-z_][\w.:-]*$/
/** `url(#id)`, in either quote style or none, with no other `url(` in the value. */
const URL_CALL = /url\(/gi
const LOCAL_URL = /url\(\s*(['"]?)#[A-Za-z_][\w.:-]*\1\s*\)/gi
const SCRIPTY = /(?:javascript|vbscript|data)\s*:|expression\s*\(|<\s*\/?\s*script/i
const VIEW_BOX = /^\s*-?\d*\.?\d+(?:e-?\d+)?(?:[\s,]+-?\d*\.?\d+(?:e-?\d+)?){3}\s*$/i

export interface IconNode {
  tag: string
  attrs: Record<string, string>
  /** Child elements, or the text of a `title` or `desc`. */
  children: IconNode[]
  text?: string
}

/** Whether every `url(` in a value is a bare reference to an id in the file. Anything else (a path, a scheme, `data:`) is refused. */
export function onlyLocalUrls(value: string): boolean {
  const calls = value.match(URL_CALL)?.length ?? 0
  const local = value.match(LOCAL_URL)?.length ?? 0
  return calls === local
}

/** The value of one attribute if it may be kept, `null` if it is dropped, and `'refuse'` if the whole icon is refused. */
function attributeValue(name: string, raw: string, element: string): string | null | 'refuse' {
  if (raw.length > MAX_VALUE) return 'refuse'
  // Control characters can hide a scheme from a reader and from a filter; there is no use for them in an icon.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw)) return 'refuse'
  if (SCRIPTY.test(raw.replace(/[\s\u0000-\u001f]+/g, ''))) return 'refuse'
  if (!onlyLocalUrls(raw)) return 'refuse'
  if (name === 'id' && !/^[A-Za-z_][\w.:-]*$/.test(raw)) return null
  if (name === 'viewBox' && element === 'svg' && !VIEW_BOX.test(raw)) return null
  return raw
}

/** The attribute's name as the cleaned tree spells it, or null when it is not on the list. `xlink:href` becomes `href`. */
function attributeName(attribute: Attr): string | null {
  const { localName, namespaceURI } = attribute
  if (localName === 'href' && (namespaceURI === null || namespaceURI === XLINK_NS)) return 'href'
  if (namespaceURI !== null) return null
  return ATTRIBUTES.has(attribute.name) ? attribute.name : null
}

class Refused extends Error {}

interface Budget {
  elements: number
  uses: number
}

/** The elements an `href` may sit on, and only ever as a reference to an id in the same file. */
const HREF_ELEMENTS: ReadonlySet<string> = new Set(['use', 'linearGradient', 'radialGradient'])

/** Dropping the element it sits on, which an attribute asks for by returning this. */
const DROP_ELEMENT = Symbol('drop element')

function hrefValue(tag: string, raw: string): string | null | typeof DROP_ELEMENT {
  const value = raw.trim()
  // A reference to anything but an id in this file is how an icon would fetch or run something.
  if (!LOCAL_ID.test(value)) return tag === 'use' ? DROP_ELEMENT : null
  return HREF_ELEMENTS.has(tag) ? value : null
}

/** One attribute as the cleaned tree keeps it: its name and value, `null` to drop just it, or a signal to drop the element. */
function cleanAttribute(tag: string, attribute: Attr): [string, string] | null | typeof DROP_ELEMENT {
  const name = attributeName(attribute)
  if (!name) return null
  if (name === 'href') {
    const value = hrefValue(tag, attribute.value)
    return value === null || value === DROP_ELEMENT ? value : [name, value]
  }
  const value = attributeValue(name, attribute.value, tag)
  if (value === 'refuse') throw new Refused(`attribute ${name}`)
  return value === null ? null : [name, value]
}

/** The attributes an element keeps, or `null` when the element itself is dropped. */
function cleanAttributes(source: Element, tag: string): Record<string, string> | null {
  const attrs: Record<string, string> = {}
  for (const attribute of Array.from(source.attributes)) {
    const kept = cleanAttribute(tag, attribute)
    if (kept === DROP_ELEMENT) return null
    if (kept) attrs[kept[0]] = kept[1]
  }
  return tag === 'use' && !attrs.href ? null : attrs
}

function cleanChildren(source: Element, tag: string, depth: number, budget: Budget): { children: IconNode[]; text?: string } {
  const children: IconNode[] = []
  let text: string | undefined
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === 1) {
      const cleaned = cleanElement(child as Element, depth + 1, budget)
      if (cleaned) children.push(cleaned)
    } else if (child.nodeType === 3 && TEXT_ELEMENTS.has(tag)) {
      text = `${text ?? ''}${child.nodeValue ?? ''}`.slice(0, MAX_TEXT)
    }
  }
  return { children, text }
}

function cleanElement(source: Element, depth: number, budget: Budget): IconNode | null {
  if (source.namespaceURI !== SVG_NS || !ELEMENTS.has(source.localName)) return null
  if (depth > MAX_DEPTH) throw new Refused('too deep')
  if (++budget.elements > MAX_ELEMENTS) throw new Refused('too many elements')
  const tag = source.localName
  if (tag === 'use' && ++budget.uses > MAX_USES) throw new Refused('too many use elements')

  const attrs = cleanAttributes(source, tag)
  if (!attrs) return null
  return { tag, attrs, ...cleanChildren(source, tag, depth, budget) }
}

/** The root of a well-formed SVG document in `source`, or null. */
function svgRoot(source: string): Element | null {
  let document: Document
  try {
    document = new DOMParser().parseFromString(source, 'image/svg+xml')
  } catch {
    return null
  }
  const root = document.documentElement
  if (!root || root.namespaceURI !== SVG_NS || root.localName !== 'svg') return null
  // A well-formedness error comes back as a document that carries a parsererror element, wherever the engine puts it.
  return document.getElementsByTagName('parsererror').length > 0 ? null : root
}

/**
 * The icon in `source` as a cleaned tree, or `null` when it cannot be drawn: oversize, not well-formed XML, not an SVG
 * document, or refused by the rules above. The caller draws the fallback icon for `null`.
 */
export function cleanSvgIcon(source: string): IconNode | null {
  if (typeof source !== 'string' || new TextEncoder().encode(source).length > ICON_MAX_BYTES) return null
  // No DTD at all: an internal subset is where entities and their expansion come from.
  if (/<!\s*(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/i.test(source)) return null
  const root = svgRoot(source)
  if (!root) return null

  try {
    const cleaned = cleanElement(root, 0, { elements: 0, uses: 0 })
    if (!cleaned) return null
    // The icon is sized by where it is drawn, so its own width and height go and the box comes from the viewBox.
    delete cleaned.attrs.width
    delete cleaned.attrs.height
    cleaned.attrs.viewBox ??= '0 0 24 24'
    return cleaned
  } catch (error) {
    if (error instanceof Refused) return null
    throw error
  }
}

const SPECIAL_ATTRS: Record<string, string> = { href: 'href' }

/** `stroke-width` is `strokeWidth` to React; the camel-cased SVG names (`viewBox`, `gradientUnits`) are already right. */
function reactName(name: string): string {
  return SPECIAL_ATTRS[name] ?? name.replace(/-([a-z])/g, (_whole, letter: string) => letter.toUpperCase())
}

/** Ids are per file, and one icon is drawn in several places at once (rail, bar, More, tab), so each drawing gets its own. */
function scoped(value: string, prefix: string): string {
  if (LOCAL_ID.test(value)) return `#${prefix}${value.slice(1)}`
  // Only inside `url(...)`: a colour such as `#fff` is not an id.
  return value.replace(/url\(\s*(['"]?)#([A-Za-z_][\w.:-]*)\1\s*\)/gi, (_whole, quote: string, id: string) => `url(${quote}#${prefix}${id}${quote})`)
}

function build(node: IconNode, prefix: string, key: number, extra?: Record<string, unknown>): ReactElement {
  const props: Record<string, unknown> = { key, ...extra }
  for (const [name, value] of Object.entries(node.attrs)) {
    if (name === 'id') props.id = `${prefix}${value}`
    else if (name === 'href' || name === 'clip-path' || name === 'mask' || name === 'fill' || name === 'stroke') props[reactName(name)] = scoped(value, prefix)
    else props[reactName(name)] = value
  }
  const kids: (ReactElement | string)[] = node.children.map((child, index) => build(child, prefix, index))
  if (node.text) kids.push(node.text)
  return createElement(node.tag, props, ...kids)
}

/** The cleaned icon as an `<svg>` of `size` pixels. `prefix` keeps its ids apart from another drawing of the same icon. */
export function renderIcon(icon: IconNode, size: number | string, prefix: string, props: Record<string, unknown> = {}): ReactElement {
  return build(icon, prefix, 0, { width: size, height: size, 'aria-hidden': true, focusable: 'false', ...props })
}

/** The cleaned tree as markup, for tests and logs. Never fed to the DOM. */
export function iconMarkup(icon: IconNode): string {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  const attrs = Object.entries(icon.attrs).map(([name, value]) => ` ${name}="${escape(value)}"`).join('')
  const inner = icon.children.map(iconMarkup).join('') + escape(icon.text ?? '')
  return `<${icon.tag}${icon.tag === 'svg' ? ` xmlns="${SVG_NS}"` : ''}${attrs}>${inner}</${icon.tag}>`
}
