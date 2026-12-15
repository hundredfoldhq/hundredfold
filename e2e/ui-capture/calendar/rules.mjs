// What every calendar screen is held to, run inside the page. The contrast rule and the clipped-text rule are those of
// docs/design/hero-theme/mockups/build (contrast.mjs, check.mjs): WCAG AA, 4.5 or 3 for large text, with backgrounds
// composited from ancestors. The rest is what a static mock-up cannot show: a value cut to an ellipsis on a screen
// where the mock-up draws it whole, one control over another, and thumb-sized targets on a phone.

/** The smallest a control may be on a phone, as the mock-ups draw them. */
export const TOUCH_PX = 44

/**
 * @param {{ root: string, touch: number | null, ellipsis: string[], allowTargets: string[] }} options `root` narrows the
 *  check to one element; `ellipsis` are the selectors whose text the mock-ups cut short.
 */
export function inspect({ root, touch, ellipsis, allowTargets }) {
  const scope = document.querySelector(root) ?? document.body
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  const parse = (colour) => {
    const match = colour.match(/^rgba?\(([^)]+)\)$/)
    if (match) { const [r, g, b, a = 1] = match[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a } }
    canvas.clearRect(0, 0, 1, 1)
    canvas.fillStyle = 'rgba(0,0,0,0)'
    canvas.fillStyle = colour
    canvas.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
    return { r, g, b, a: a / 255 }
  }
  const over = (top, under) => {
    const a = top.a + under.a * (1 - top.a)
    const mix = (key) => (a === 0 ? 0 : (top[key] * top.a + under[key] * under.a * (1 - top.a)) / a)
    return { r: mix('r'), g: mix('g'), b: mix('b'), a }
  }
  const luminance = ({ r, g, b }) => {
    const [x, y, z] = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * x + 0.7152 * y + 0.0722 * z
  }
  const chainOf = (el) => { const out = []; for (let e = el; e; e = e.parentElement) out.push(e); return out }
  const isImage = (value) => value !== 'none' && !value.startsWith('url(')
  function backgroundOf(el) {
    const layers = []
    for (const e of chainOf(el)) {
      const style = getComputedStyle(e)
      if (isImage(style.backgroundImage)) return null
      const colour = parse(style.backgroundColor)
      layers.push({ colour, opacity: parseFloat(style.opacity) })
      if (colour.a === 1) break
    }
    return layers.reduceRight((under, { colour }) => (colour.a > 0 ? over(colour, under) : under), { r: 255, g: 255, b: 255, a: 1 })
  }
  // On the screen, and not scrolled out of or cut off by whatever holds it.
  function visibleRect(el) {
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') return null
    let { left, top, right, bottom } = el.getBoundingClientRect()
    for (const e of chainOf(el).slice(1)) {
      const { overflowX, overflowY } = getComputedStyle(e)
      if (overflowX === 'visible' && overflowY === 'visible') continue
      const box = e.getBoundingClientRect()
      left = Math.max(left, box.left); right = Math.min(right, box.right)
      top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom)
    }
    left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, innerWidth); bottom = Math.min(bottom, innerHeight)
    return right - left > 1 && bottom - top > 1 ? { left, top, right, bottom } : null
  }
  const srOnly = (el) => { const box = el.getBoundingClientRect(); return box.width <= 1 || box.height <= 1 || el.closest('.sr-only') !== null }
  const hidden = (el) => el.closest('[aria-hidden=true],[inert]') !== null
  const words = (el) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
  const name = (el) => `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ''} "${el.getAttribute('aria-label')?.slice(0, 60) ?? words(el)}"`

  const found = { contrast: [], clipped: [], ellipsis: [], overflow: [], covered: [], targets: [], unchecked: [] }

  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement
    if (!node.nodeValue.trim() || !el || seen.has(el) || hidden(el) || srOnly(el) || !visibleRect(el)) continue
    seen.add(el)
    // A disabled control is outside the contrast rule (WCAG 1.4.3).
    if (el.closest(':disabled,[aria-disabled=true],[data-disabled]')) continue
    const style = getComputedStyle(el)
    const background = backgroundOf(el)
    if (!background) { found.unchecked.push(words(el)); continue }
    const opacity = chainOf(el).reduce((all, e) => all * parseFloat(getComputedStyle(e).opacity), 1)
    const colour = parse(style.color)
    const ink = over({ ...colour, a: colour.a * opacity }, background)
    const [a, b] = [luminance(ink), luminance(background)]
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    const size = parseFloat(style.fontSize)
    const large = size >= 24 || (size >= 18.66 && parseInt(style.fontWeight, 10) >= 700)
    if (ratio < (large ? 3 : 4.5)) found.contrast.push(`${ratio.toFixed(2)} at ${size}px: ${name(el)}`)
  }

  for (const el of scope.querySelectorAll('*')) {
    if (hidden(el) || srOnly(el) || !visibleRect(el)) continue
    const style = getComputedStyle(el)
    const hides = (value) => value === 'hidden' || value === 'clip'
    const wide = el.scrollWidth > el.clientWidth + 1
    const tall = el.scrollHeight > el.clientHeight + 1
    if (words(el) && hides(style.overflowX) && wide) {
      if (style.textOverflow !== 'ellipsis') found.clipped.push(`across by ${el.scrollWidth - el.clientWidth}px: ${name(el)}`)
      else if (!ellipsis.some((selector) => el.closest(selector))) found.ellipsis.push(name(el))
    }
    if (words(el) && hides(style.overflowY) && tall && style.getPropertyValue('-webkit-line-clamp') === 'none') found.clipped.push(`down by ${el.scrollHeight - el.clientHeight}px: ${name(el)}`)
    // A scroller that scrolls sideways was never meant to: nothing in the calendar does, but the config file, whose
    // lines are numbered and so never wrap.
    if (/auto|scroll/.test(style.overflowX) && wide && !el.matches('textarea')) found.overflow.push(`scrolls sideways by ${el.scrollWidth - el.clientWidth}px: ${name(el)}`)
    // Text that runs out of its own button or chip, without anything hiding it.
    if (el.matches('button,a,[role=tab],span') && style.display !== 'inline' && style.overflowX === 'visible' && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) {
      found.overflow.push(`spills by ${el.scrollWidth - el.clientWidth}px: ${name(el)}`)
    }
  }

  const controls = [...scope.querySelectorAll('button,a[href],input,select,textarea,[role=button],[role=switch],[role=tab],[role=menuitem]')]
    .filter((el) => !hidden(el) && !srOnly(el) && !el.closest(':disabled'))
  for (const el of controls) {
    const rect = visibleRect(el)
    if (!rect) continue
    // A radio or a checkbox is pressed on its label, all of it.
    const box = (el.matches('[type=radio],[type=checkbox]') && el.closest('label') || el).getBoundingClientRect()
    // Something else answers a press on its middle.
    const middle = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)
    // The tab bar and the Todo page's comment box lie over the end of what scrolls under them.
    if (middle && !middle.closest('nav, [data-testid=task-composer-mobile]') && !el.contains(middle) && !middle.contains(el) && !(middle.closest('label')?.control === el)) found.covered.push(`${name(el)} is under ${name(middle)}`)
    if (touch !== null && !allowTargets.some((selector) => el.matches(selector))) {
      // A control may answer further out than it is drawn: what counts is where a press lands on it.
      const reach = (dx, dy) => { const hit = document.elementFromPoint((box.left + box.right) / 2 + dx, (box.top + box.bottom) / 2 + dy); return hit !== null && (el.contains(hit) || hit.closest('label')?.control === el || hit === el.parentElement?.closest('label')) }
      const half = touch / 2 - 1
      const tallEnough = box.height >= touch - 0.5 || (reach(0, -half) && reach(0, half))
      const wideEnough = box.width >= touch - 0.5 || (reach(-half, 0) && reach(half, 0))
      const cut = rect.bottom - rect.top < box.height - 1 || rect.right - rect.left < box.width - 1
      if (!cut && !(tallEnough && wideEnough)) found.targets.push(`${Math.round(box.width)}×${Math.round(box.height)}: ${name(el)}`)
    }
  }

  const page = document.scrollingElement ?? document.documentElement
  if (page.scrollWidth > page.clientWidth) found.overflow.push(`the page scrolls sideways by ${page.scrollWidth - page.clientWidth}px`)
  if (page.scrollHeight > page.clientHeight + 1) found.overflow.push(`the page itself scrolls down by ${page.scrollHeight - page.clientHeight}px`)
  return Object.fromEntries(Object.entries(found).map(([rule, items]) => [rule, [...new Set(items)]]))
}

/** What fails a screen. `ellipsis` and `unchecked` are listed for a person to judge. */
export const FAILING = ['contrast', 'clipped', 'overflow', 'covered', 'targets']
