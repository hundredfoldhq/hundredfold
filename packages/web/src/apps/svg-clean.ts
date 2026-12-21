/**
 * Cleaning an app's `icon.svg` before the dashboard draws it inline (research R14).
 *
 * The gateway serves the file as bytes only. Everything that makes it safe to draw happens here, and it is built as a
 * rebuild rather than a filter: the file is parsed as XML, then a fresh tree is made from only the elements and
 * attributes on the lists below. The result is a plain tree of tags and strings that `renderIcon` turns into React
 * elements, so no markup string is ever handed to `innerHTML`.
 *
 * A browser reads a presentation attribute as CSS, so a value is not judged by what it must not contain (an escape such
 * as `u\72l(` or a function such as `image-set(` would get past any such list) but by what it may be: each attribute
 * has a grammar, and a value outside it refuses the file.
 *
 * A file that cannot be made safe is refused whole (the caller draws the fallback icon): a parse error, a DOCTYPE or
 * entity, more than 16 KB, a value outside its attribute's grammar, or a size past the element, depth and `use` caps.
 * Dropping an element or an attribute the lists do not name is not a refusal: the rest of the icon still draws. So are
 * the root's `transform`, which would draw outside the box, and a reference made from inside a `mask` or `clipPath`,
 * which is how references chain into more drawing than a tab survives.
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

const NUMBER = String.raw`[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d{1,2})?`
const LENGTH = `${NUMBER}(?:%|px|em|ex|pt|pc|mm|cm|in)?`
const ID = String.raw`[A-Za-z_][\w.:-]*`
/** `url(#id)`, in either quote style or none. The only function but a colour or a transform that any value may hold. */
const LOCAL_URL = String.raw`url\(\s*(?:#${ID}|'#${ID}'|"#${ID}")\s*\)`

const whole = (pattern: string) => new RegExp(`^\\s*(?:${pattern})\\s*$`, 'i')
const list = (item: string) => `${item}(?:(?:\\s*,\\s*|\\s+)${item})*`

const SIZE = whole(LENGTH)
/** `none`, `currentColor` and the other keywords and named colours (letters only, so never a function), a hex or
 *  `rgb`/`hsl` colour, or a gradient of this file. */
const PAINT = whole(String.raw`[a-z]+|#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|hsl)a?\([\d\s.,%/+-]*\)|${LOCAL_URL}(?:\s+(?:none|currentColor))?`)
const REFERENCE = whole(`none|${LOCAL_URL}`)
const TRANSFORM_FUNCTION = String.raw`(?:matrix|translate|scale|rotate|skewX|skewY)\s*\(\s*${list(NUMBER)}\s*\)`
/** One or more of them; SVG needs nothing between two, and a function's name keeps them apart. */
const TRANSFORM = whole(String.raw`${TRANSFORM_FUNCTION}(?:[\s,]*${TRANSFORM_FUNCTION})*`)
const WORDS = whole(String.raw`[a-z-]+(?:\s+[a-z-]+)*`)
const NUMBERS = whole(list(NUMBER))
const PATH = /^[MZLHVCSQTA\d\s.,+-]*(?:e[-+]?\d[MZLHVCSQTAe\d\s.,+-]*)?$/i
const VIEW_BOX = whole(String.raw`${NUMBER}(?:[\s,]+${NUMBER}){3}`)

/**
 * Presentation and geometry attributes, each with the grammar its value must have. `style`, `class`, `filter`, dashes,
 * every `on*` and anything with a namespace are not here. `id` and `viewBox` are dropped rather than refused when bad.
 */
const ATTRIBUTES: ReadonlyMap<string, RegExp> = new Map([
  ...['fill', 'stroke', 'color', 'stop-color'].map((name) => [name, PAINT] as const),
  ...['clip-path', 'mask'].map((name) => [name, REFERENCE] as const),
  ...['transform', 'gradientTransform'].map((name) => [name, TRANSFORM] as const),
  ...['cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'fx', 'fy', 'offset', 'stroke-width', 'stroke-miterlimit', 'opacity', 'fill-opacity', 'stroke-opacity', 'stop-opacity'].map((name) => [name, SIZE] as const),
  ...['fill-rule', 'clip-rule', 'stroke-linecap', 'stroke-linejoin', 'gradientUnits', 'spreadMethod', 'clipPathUnits', 'maskUnits', 'maskContentUnits', 'vector-effect', 'preserveAspectRatio'].map((name) => [name, WORDS] as const),
  ['points', NUMBERS],
  ['d', PATH],
  ['id', whole(ID)],
  ['viewBox', VIEW_BOX],
])

/** The only attributes that may hold a reference besides `href`. */
const REFERENCE_ATTRIBUTES: ReadonlySet<string> = new Set(['fill', 'stroke', 'clip-path', 'mask'])
/** The only thing `href` may be, and then only to an id in the same file. */
const LOCAL_ID = new RegExp(`^#${ID}$`)
const DROPPED_WHEN_BAD: ReadonlySet<string> = new Set(['id', 'viewBox'])

export interface IconNode {
  tag: string
  attrs: Record<string, string>
  /** Child elements, or the text of a `title` or `desc`. */
  children: IconNode[]
  text?: string
}

/** Whether `value` is one `name` may have. An attribute that is not on the list has no value it may have. */
export function allowedValue(name: string, value: string): boolean {
  const grammar = ATTRIBUTES.get(name)
  // No backslash in anything: it is how CSS spells a name the grammar would not recognise.
  return !!grammar && value.length <= MAX_VALUE && !value.includes('\\') && grammar.test(value)
}

/** The value of one attribute if it may be kept, `null` if it is dropped, and `'refuse'` if the whole icon is refused. */
function attributeValue(name: string, raw: string): string | null | 'refuse' {
  if (allowedValue(name, raw)) return raw
  return DROPPED_WHEN_BAD.has(name) && !raw.includes('\\') && !raw.includes('(') && !raw.includes(':') ? null : 'refuse'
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
  const value = attributeValue(name, attribute.value)
  if (value === 'refuse') throw new Refused(`attribute ${name}`)
  return value === null ? null : [name, value]
}

/** What a `mask` or `clipPath` draws may not refer on: no further mask or clip, and no `use`. */
const REFERRING: ReadonlySet<string> = new Set(['mask', 'clip-path'])
const MASKING: ReadonlySet<string> = new Set(['mask', 'clipPath'])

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

function cleanChildren(source: Element, tag: string, depth: number, budget: Budget, masked: boolean): { children: IconNode[]; text?: string } {
  const children: IconNode[] = []
  let text: string | undefined
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === 1) {
      const cleaned = cleanElement(child as Element, depth + 1, budget, masked)
      if (cleaned) children.push(cleaned)
    } else if (child.nodeType === 3 && TEXT_ELEMENTS.has(tag)) {
      text = `${text ?? ''}${child.nodeValue ?? ''}`.slice(0, MAX_TEXT)
    }
  }
  return { children, text }
}

/** Counts an element against the caps, which refuse the file. */
function spend(tag: string, depth: number, budget: Budget): void {
  if (depth > MAX_DEPTH) throw new Refused('too deep')
  if (++budget.elements > MAX_ELEMENTS) throw new Refused('too many elements')
  if (tag === 'use' && ++budget.uses > MAX_USES) throw new Refused('too many use elements')
}

function cleanElement(source: Element, depth: number, budget: Budget, inMask = false): IconNode | null {
  if (source.namespaceURI !== SVG_NS || !ELEMENTS.has(source.localName)) return null
  const tag = source.localName
  spend(tag, depth, budget)

  const masked = inMask || MASKING.has(tag)
  const attrs = masked && tag === 'use' ? null : cleanAttributes(source, tag)
  if (!attrs) return null
  if (masked) for (const name of REFERRING) delete attrs[name]
  return { tag, attrs, ...cleanChildren(source, tag, depth, budget, masked) }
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
    // A transform on the root moves and scales the box itself, over whatever is beside the icon.
    delete cleaned.attrs.transform
    cleaned.attrs.viewBox ??= '0 0 24 24'
    // Drawn in the colour of where it is, unless the file says what its shapes are filled with.
    cleaned.attrs.fill ??= 'currentColor'
    return cleaned
  } catch (error) {
    if (error instanceof Refused) return null
    throw error
  }
}

/** `stroke-width` is `strokeWidth` to React; the camel-cased SVG names (`viewBox`, `gradientUnits`) are already right. */
function reactName(name: string): string {
  return name.replace(/-([a-z])/g, (_whole, letter: string) => letter.toUpperCase())
}

/** Ids are per file, and one icon is drawn in several places at once (rail, bar, More, tab), so each drawing gets its
 *  own. Only `href` is a bare `#id`; elsewhere a `#` outside `url(...)` is a colour. */
function scoped(name: string, value: string, prefix: string): string {
  if (name === 'href') return `#${prefix}${value.slice(1)}`
  if (name === 'id') return `${prefix}${value}`
  if (!REFERENCE_ATTRIBUTES.has(name)) return value
  return value.replace(/(url\(\s*['"]?)#/gi, `$1#${prefix}`)
}

function build(node: IconNode, prefix: string, key: number, extra?: Record<string, unknown>): ReactElement {
  const props: Record<string, unknown> = { key, ...extra }
  for (const [name, value] of Object.entries(node.attrs)) props[reactName(name)] = scoped(name, value, prefix)
  const kids: (ReactElement | string)[] = node.children.map((child, index) => build(child, prefix, index))
  if (node.text) kids.push(node.text)
  return createElement(node.tag, props, ...kids)
}

/** The cleaned icon as an `<svg>` of `size` pixels. `prefix` keeps its ids apart from another drawing of the same icon. */
export function renderIcon(icon: IconNode, size: number | string, prefix: string, props: Record<string, unknown> = {}): ReactElement {
  // Clipped to its box whatever the page's own styles say of an svg.
  return build(icon, prefix, 0, { width: size, height: size, 'aria-hidden': true, focusable: 'false', overflow: 'hidden', style: { overflow: 'hidden' }, ...props })
}

/** The cleaned tree as markup, for tests and logs. Never fed to the DOM. */
export function iconMarkup(icon: IconNode): string {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  const attrs = Object.entries(icon.attrs).map(([name, value]) => ` ${name}="${escape(value)}"`).join('')
  const inner = icon.children.map(iconMarkup).join('') + escape(icon.text ?? '')
  return `<${icon.tag}${icon.tag === 'svg' ? ` xmlns="${SVG_NS}"` : ''}${attrs}>${inner}</${icon.tag}>`
}
