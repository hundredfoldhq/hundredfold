// Run inside the page by rules.mjs, as one script: it may import nothing.

const RATIO = 4.5
const LARGE_RATIO = 3

/* ── Colour ─────────────────────────────────────────────────────────────────── */

const pixel = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })

/** Any CSS colour, as the browser paints it. */
function parseColour(colour) {
  const match = colour.match(/^rgba?\(([^)]+)\)$/)
  if (match) {
    const [r, g, b, a = 1] = match[1].split(/[ ,/]+/).filter(Boolean).map(Number)
    return { r, g, b, a }
  }
  pixel.clearRect(0, 0, 1, 1)
  pixel.fillStyle = 'rgba(0,0,0,0)'
  pixel.fillStyle = colour
  pixel.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data
  return { r, g, b, a: a / 255 }
}

function over(top, under) {
  const a = top.a + under.a * (1 - top.a)
  const mix = (key) => (a === 0 ? 0 : (top[key] * top.a + under[key] * under.a * (1 - top.a)) / a)
  return { r: mix('r'), g: mix('g'), b: mix('b'), a }
}

function luminance({ r, g, b }) {
  const [x, y, z] = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * x + 0.7152 * y + 0.0722 * z
}

function ratioOf(one, other) {
  const [a, b] = [luminance(one), luminance(other)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/** An element and everything that holds it, nearest first. */
function chainOf(el) {
  const out = []
  for (let e = el; e; e = e.parentElement) out.push(e)
  return out
}

/** What is painted behind an element's text; none behind a gradient, which a person judges. */
function backgroundOf(el) {
  const layers = []
  for (const e of chainOf(el)) {
    const { backgroundImage, backgroundColor } = getComputedStyle(e)
    if (backgroundImage !== 'none' && !backgroundImage.startsWith('url(')) return null
    const colour = parseColour(backgroundColor)
    layers.push(colour)
    if (colour.a === 1) break
  }
  return layers.reduceRight((under, colour) => (colour.a > 0 ? over(colour, under) : under), { r: 255, g: 255, b: 255, a: 1 })
}

/* ── What is on the screen ──────────────────────────────────────────────────── */

const narrowed = (rect, box) => ({
  left: Math.max(rect.left, box.left), top: Math.max(rect.top, box.top),
  right: Math.min(rect.right, box.right), bottom: Math.min(rect.bottom, box.bottom),
})

/** The part of an element on the screen, and not scrolled out of or cut off by whatever holds it. */
function visibleRect(el) {
  const { visibility, display } = getComputedStyle(el)
  if (visibility === 'hidden' || display === 'none') return null
  const holders = chainOf(el).slice(1).filter((e) => {
    const { overflowX, overflowY } = getComputedStyle(e)
    return overflowX !== 'visible' || overflowY !== 'visible'
  })
  const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
  const rect = [...holders.map((e) => e.getBoundingClientRect()), screen].reduce(narrowed, el.getBoundingClientRect())
  return rect.right - rect.left > 1 && rect.bottom - rect.top > 1 ? rect : null
}

function isForReadersOnly(el) {
  const box = el.getBoundingClientRect()
  return box.width <= 1 || box.height <= 1 || el.closest('.sr-only') !== null
}

const isSeen = (el) => el.closest('[aria-hidden=true],[inert]') === null && !isForReadersOnly(el) && visibleRect(el) !== null
const opacityOf = (el) => chainOf(el).reduce((all, e) => all * parseFloat(getComputedStyle(e).opacity), 1)
/** Words a sighted reader sees, though a screen reader may be given others in their place. */
const isRead = (el) => el.closest('[inert]') === null && !isForReadersOnly(el) && opacityOf(el) > 0 && visibleRect(el) !== null
const wordsOf = (el) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)

function nameOf(el) {
  const id = el.dataset.testid ? `[${el.dataset.testid}]` : ''
  return `${el.tagName.toLowerCase()}${id} "${el.getAttribute('aria-label')?.slice(0, 60) ?? wordsOf(el)}"`
}

/* ── The rules: each adds what breaks it to `found` ─────────────────────────── */

/** A mark between words, which says nothing by itself. */
const SEPARATOR = /^[/·•|]$/

/** Every element with words of its own. A disabled control is outside the contrast rule (WCAG 1.4.3). */
function textElements(scope) {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  const holders = new Set()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.trim() && !SEPARATOR.test(node.nodeValue.trim()) && node.parentElement) holders.add(node.parentElement)
  return [...holders].filter((el) => isRead(el) && !el.closest(':disabled,[aria-disabled=true],[data-disabled]'))
}

function checkContrast(el, found) {
  const background = backgroundOf(el)
  if (!background) return void found.unchecked.push(wordsOf(el))
  const { color, fontSize, fontWeight } = getComputedStyle(el)
  const colour = parseColour(color)
  const ratio = ratioOf(over({ ...colour, a: colour.a * opacityOf(el) }, background), background)
  const size = parseFloat(fontSize)
  const isLarge = size >= 24 || (size >= 18.66 && parseInt(fontWeight, 10) >= 700)
  if (ratio < (isLarge ? LARGE_RATIO : RATIO)) found.contrast.push(`${ratio.toFixed(2)} at ${size}px: ${nameOf(el)}`)
}

/** What gives up whole lines when there is no room for them, all of which are in its name. Half a line is still a fault. */
const SHEDS_LINES = '.cal-ev__in, .cal-ev__meta, .cal-hd__load'

/** Whether a box cuts through a line of its words, at its foot or its side, and does not only leave lines out. */
function cutsALine(el) {
  const { bottom: foot, right: side } = el.getBoundingClientRect()
  const range = document.createRange()
  range.selectNodeContents(el)
  return [...range.getClientRects()].some((line) => line.top < foot - 2 && (line.bottom > foot + 2 || line.right > side + 1))
}

const hides = (value) => value === 'hidden' || value === 'clip'

/** Words cut off by their own box: without a sign of it, or to an ellipsis where the mock-ups draw none. */
function checkClipped(el, found, ellipsis) {
  if (!wordsOf(el)) return
  if (el.matches(SHEDS_LINES) && !cutsALine(el)) return
  const style = getComputedStyle(el)
  const [across, down] = [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]
  if (hides(style.overflowX) && across > 1) {
    if (style.textOverflow !== 'ellipsis') found.clipped.push(`across by ${across}px: ${nameOf(el)}`)
    else if (!ellipsis.some((selector) => el.closest(selector))) found.ellipsis.push(nameOf(el))
  }
  if (hides(style.overflowY) && down > 1 && style.getPropertyValue('-webkit-line-clamp') === 'none') found.clipped.push(`down by ${down}px: ${nameOf(el)}`)
}

/** How far an element's words run past its right edge. Its touch area may reach further out, and is no part of them. */
function spillOf(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let right = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (isForReadersOnly(node.parentElement)) continue
    range.selectNodeContents(node)
    right = Math.max(right, range.getBoundingClientRect().right)
  }
  return Math.round(right - el.getBoundingClientRect().right)
}

function checkOverflow(el, found) {
  const style = getComputedStyle(el)
  const across = el.scrollWidth - el.clientWidth
  // Nothing in the calendar is meant to scroll sideways, but the config file, whose lines are numbered and so never wrap.
  if (/auto|scroll/.test(style.overflowX) && across > 1 && !el.matches('textarea')) found.overflow.push(`scrolls sideways by ${across}px: ${nameOf(el)}`)
  // Text that runs out of its own button or chip, without anything hiding it.
  const isBox = el.matches('button,a,[role=tab],span') && style.display !== 'inline' && el.clientWidth > 0
  if (isBox && style.overflowX === 'visible' && across > 2 && spillOf(el) > 2) found.overflow.push(`spills by ${spillOf(el)}px: ${nameOf(el)}`)
}

/** Whether a press on `hit` is a press on the control, as its label's is. */
function answersFor(hit, el) {
  if (!hit) return false
  return el.contains(hit) || hit.closest('label')?.control === el || hit === el.parentElement?.closest('label')
}

/** A phone's title bar, its tab bar and the Todo page's comment box lie over the ends of what scrolls under them. */
const OVER_THE_ENDS = 'nav, [data-chat-mobile-header], [data-testid=task-composer-mobile]'

function checkCovered(el, found) {
  const { left, top, right, bottom } = visibleRect(el)
  const middle = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
  if (!middle || middle.closest(OVER_THE_ENDS) || middle.contains(el) || answersFor(middle, el)) return
  found.covered.push(`${nameOf(el)} is under ${nameOf(middle)}`)
}

/** A radio or a checkbox is pressed on its label, all of it. */
const pressedOn = (el) => (el.matches('[type=radio],[type=checkbox]') && el.closest('label')) || el

/** Whether a control is the size of a thumb. It may answer further out than it is drawn: what counts is where a press lands on it. */
function isThumbSized(el, box, touch) {
  const [x, y, half] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2, touch / 2 - 1]
  const reaches = (dx, dy) => answersFor(document.elementFromPoint(x + dx, y + dy), el) && answersFor(document.elementFromPoint(x - dx, y - dy), el)
  return (box.height >= touch - 0.5 || reaches(0, half)) && (box.width >= touch - 0.5 || reaches(half, 0))
}

function checkTarget(el, found, touch) {
  const box = pressedOn(el).getBoundingClientRect()
  const seen = visibleRect(el)
  const own = el.getBoundingClientRect()
  const isCut = seen.bottom - seen.top < own.height - 1 || seen.right - seen.left < own.width - 1
  if (!isCut && !isThumbSized(el, box, touch)) found.targets.push(`${Math.round(box.width)}×${Math.round(box.height)}: ${nameOf(el)}`)
}

/** A control past the edge of the dialog it is in, over whatever is behind. */
function checkHeld(el, found) {
  const dialog = el.closest('[role=dialog], [role=alertdialog]')
  const by = dialog ? el.getBoundingClientRect().right - dialog.getBoundingClientRect().right : 0
  if (by > 1) found.overflow.push(`out of its dialog by ${Math.round(by)}px: ${nameOf(el)}`)
}

function checkPage(found) {
  const page = document.scrollingElement ?? document.documentElement
  if (page.scrollWidth > page.clientWidth) found.overflow.push(`the page scrolls sideways by ${page.scrollWidth - page.clientWidth}px`)
  if (page.scrollHeight > page.clientHeight + 1) found.overflow.push(`the page itself scrolls down by ${page.scrollHeight - page.clientHeight}px`)
}

const CONTROLS = 'button,a[href],input,select,textarea,[role=button],[role=switch],[role=tab],[role=menuitem]'

/**
 * @param {{ root: string, touch: number | null, blockTouch: number, blocks: string, ellipsis: string[], allowTargets: string[], allowContrast: string[], floats: string[] }} options `root` narrows the
 *  check to one element; `ellipsis` are the selectors whose text the mock-ups cut short; `floats` those with a label that
 *  is drawn outside them.
 */
// oxlint-disable-next-line no-unused-vars -- rules.mjs calls it, in the page
function inspect({ root, touch, blockTouch, blocks, ellipsis, allowTargets, allowContrast, floats }) {
  const scope = document.querySelector(root)
  if (!scope) throw new Error(`nothing on the page matches ${root}`)
  const found = { contrast: [], clipped: [], ellipsis: [], overflow: [], covered: [], targets: [], unchecked: [] }
  for (const el of textElements(scope)) if (!allowContrast.some((selector) => el.closest(selector))) checkContrast(el, found)
  for (const el of [...scope.querySelectorAll('*')].filter(isSeen)) {
    checkClipped(el, found, ellipsis)
    if (!floats.some((selector) => el.matches(selector))) checkOverflow(el, found)
  }
  for (const el of [...scope.querySelectorAll(CONTROLS)].filter((one) => isSeen(one) && !one.closest(':disabled'))) {
    checkCovered(el, found)
    checkHeld(el, found)
    if (touch !== null && !allowTargets.some((selector) => el.matches(selector))) checkTarget(el, found, el.matches(blocks) ? Math.min(touch, blockTouch) : touch)
  }
  checkPage(found)
  return Object.fromEntries(Object.entries(found).map(([rule, items]) => [rule, [...new Set(items)]]))
}
