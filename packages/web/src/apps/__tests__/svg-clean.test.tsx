import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { allowedValue, cleanSvgIcon, ICON_MAX_BYTES, iconMarkup, renderIcon } from '../svg-clean'

const NS = 'xmlns="http://www.w3.org/2000/svg"'
const svg = (inner: string, attrs = '') => `<svg ${NS} viewBox="0 0 24 24" ${attrs}>${inner}</svg>`
const markup = (source: string) => {
  const icon = cleanSvgIcon(source)
  return icon ? iconMarkup(icon) : null
}

describe('cleanSvgIcon', () => {
  it('keeps a plain icon drawn in currentColor', () => {
    const out = markup(svg('<path d="M3 3h18v18H3z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="currentColor"/>'))
    expect(out).toContain('<path d="M3 3h18v18H3z" fill="none" stroke="currentColor" stroke-width="2"></path>')
    expect(out).toContain('<circle cx="12" cy="12" r="4" fill="currentColor"></circle>')
    expect(out).toContain('viewBox="0 0 24 24"')
  })

  it('drops a script element and everything inside it', () => {
    const out = markup(svg('<script>alert(1)</script><path d="M0 0h1"/>'))
    expect(out).not.toMatch(/script|alert/i)
    expect(out).toContain('<path d="M0 0h1">')
  })

  it('drops every on* attribute, whatever its case', () => {
    const out = markup(svg('<path d="M0 0h1" onclick="alert(1)" onLoad="alert(2)" ONMOUSEOVER="alert(3)"/>', 'onload="alert(4)"'))
    expect(out).not.toMatch(/on[a-z]+=/i)
    expect(out).not.toContain('alert')
  })

  it('drops foreignObject with the HTML inside it', () => {
    const out = markup(svg('<foreignObject width="24" height="24"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></div></foreignObject><rect width="2" height="2"/>'))
    expect(out).not.toMatch(/foreignObject|div|img|onerror/)
    expect(out).toContain('<rect')
  })

  it('drops a <style> element and the style and class attributes', () => {
    const out = markup(svg('<style>path{fill:url(https://evil.example/x)}</style><path class="a" style="fill:red" d="M0 0h1"/>'))
    expect(out).not.toMatch(/style|class|evil/)
    expect(out).toContain('<path d="M0 0h1">')
  })

  it.each([
    ['an external https href', '<use href="https://evil.example/a.svg#x"/>'],
    ['an external xlink href', '<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="//evil.example/a.svg#x"/>'],
    ['a javascript: href', '<use href="javascript:alert(1)"/>'],
    ['a data: href', '<use href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>'],
    ['a relative file href', '<use href="other.svg#x"/>'],
  ])('drops a use element with %s', (_name, element) => {
    const out = markup(svg(`${element}<rect width="2" height="2"/>`))
    expect(out).not.toMatch(/use|evil|javascript|data:|other\.svg/)
    expect(out).toContain('<rect')
  })

  it('keeps a use of an id in the same file, in either href spelling', () => {
    const out = markup(svg('<defs><path id="p" d="M0 0h1"/></defs><use href="#p"/><use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#p"/>'))
    expect(out?.match(/<use href="#p">/g)).toHaveLength(2)
  })

  it('does not take an href on an element that cannot carry one', () => {
    expect(markup(svg('<path d="M0 0h1" href="#p"/>'))).not.toContain('href')
  })

  it('drops attributes and elements the lists do not name', () => {
    const out = markup(svg('<image href="#p" width="2" height="2"/><a href="https://evil.example"><path d="M0 0h1" filter="url(#f)" data-x="1" xml:space="preserve"/></a><animate attributeName="d" to="M1 1"/><path d="M1 1h1"/>'))
    expect(out).not.toMatch(/image|<a|animate|data-x|filter|xml:space|evil/)
    expect(out).toContain('<path d="M1 1h1">')
  })

  it('keeps title and desc text but no other text', () => {
    const out = markup(svg('<title>Clock</title><desc>A clock</desc><g>stray text</g>'))
    expect(out).toContain('<title>Clock</title>')
    expect(out).toContain('<desc>A clock</desc>')
    expect(out).not.toContain('stray')
  })

  it('refuses a file past 16 KB', () => {
    const big = svg(`<path d="M0 0h1"/><title>${'a'.repeat(ICON_MAX_BYTES)}</title>`)
    expect(cleanSvgIcon(big)).toBeNull()
    expect(cleanSvgIcon(svg('<path d="M0 0h1"/>'))).not.toBeNull()
  })

  it('counts bytes, not characters', () => {
    const wide = svg(`<title>${'é'.repeat(ICON_MAX_BYTES / 2)}</title>`)
    expect(wide.length).toBeLessThan(ICON_MAX_BYTES)
    expect(cleanSvgIcon(wide)).toBeNull()
  })

  it.each([
    ['unclosed tags', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1">'],
    ['not XML at all', 'hello'],
    ['an empty file', ''],
    ['a bare ampersand', svg('<title>a & b</title>')],
    ['HTML', '<html><body><svg><path d="M0 0h1"/></svg></body></html>'],
    ['an svg with no namespace', '<svg viewBox="0 0 24 24"><path d="M0 0h1"/></svg>'],
    ['a different root element', '<g xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></g>'],
  ])('draws the fallback for %s', (_name, source) => {
    expect(cleanSvgIcon(source)).toBeNull()
  })

  it('refuses a DOCTYPE and entity declarations', () => {
    const entity = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]>${svg('<title>&b;</title>')}`
    expect(cleanSvgIcon(entity)).toBeNull()
    expect(cleanSvgIcon(`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${svg('<path d="M0 0h1"/>')}`)).toBeNull()
  })

  it('ignores comments and processing instructions', () => {
    const out = markup(`<?xml version="1.0"?><?xml-stylesheet href="https://evil.example/s.css"?>${svg('<!-- <script>alert(1)</script> --><path d="M0 0h1"/>')}`)
    expect(out).not.toMatch(/evil|alert|script/)
    expect(out).toContain('<path')
  })

  it('does not take the width and height of the file, so the drawing site sizes it', () => {
    const out = markup(svg('<path d="M0 0h1"/>', 'width="9999" height="9999"'))
    expect(out).not.toMatch(/9999/)
  })

  it('gives an icon with a malformed viewBox the standard one', () => {
    expect(markup(`<svg ${NS} viewBox="oops"><path d="M0 0h1"/></svg>`)).toContain('viewBox="0 0 24 24"')
    expect(cleanSvgIcon(`<svg ${NS} viewBox="javascript:1"><path d="M0 0h1"/></svg>`)).toBeNull()
  })

  it('refuses a file with too many elements or too much nesting', () => {
    expect(cleanSvgIcon(svg('<rect width="1" height="1"/>'.repeat(201)))).toBeNull()
    expect(cleanSvgIcon(svg(`${'<g>'.repeat(14)}<rect width="1" height="1"/>${'</g>'.repeat(14)}`))).toBeNull()
  })

  it('refuses a file with more use elements than a reference loop needs', () => {
    expect(cleanSvgIcon(svg(`<defs><g id="a"><rect width="1" height="1"/></g></defs>${'<use href="#a"/>'.repeat(9)}`))).toBeNull()
    expect(cleanSvgIcon(svg(`<defs><g id="a"><rect width="1" height="1"/></g></defs>${'<use href="#a"/>'.repeat(8)}`))).not.toBeNull()
  })
})

describe('attribute values', () => {
  it.each([
    ['fill', 'url(#a)', true],
    ['fill', 'url( #a )', true],
    ['fill', "url('#a')", true],
    ['fill', 'url("#a")', true],
    ['mask', 'url(#a)', true],
    ['fill', 'none', true],
    ['fill', 'currentColor', true],
    ['fill', '#ffffff', true],
    ['stroke', 'rgb(1, 2, 3)', true],
    ['stroke', 'hsl(10 20% 30% / 0.5)', true],
    ['transform', 'translate(1 2) rotate(45,12,12)', true],
    ['stroke-width', '1.5', true],
    ['gradientTransform', 'translate(1,2)rotate(3)', true],
    ['d', 'M3 3h18v18H3z a1.5e-2 1 0 0 1 2 2', true],
    ['fill', 'url(https://evil.example/a.svg#a)', false],
    ['fill', 'url(//evil.example/a.svg)', false],
    ['fill', 'url(a.svg#a)', false],
    ['fill', 'url(data:image/svg+xml;base64,AAAA)', false],
    ['fill', 'url(javascript:alert(1))', false],
    ['fill', 'url(#a) url(https://evil.example/x)', false],
    ['fill', 'URL(https://evil.example/x)', false],
    ['fill', 'url(#)', false],
    ['fill', 'url(', false],
    ['fill', String.raw`u\72l(http://other.example/x)`, false],
    ['stroke', String.raw`u\rl(http://other.example/x)`, false],
    ['clip-path', String.raw`u\72l(http://other.example/x)`, false],
    ['mask', String.raw`u\72l(http://other.example/x)`, false],
    ['mask', "image-set('http://other.example/x.png' 1x)", false],
    ['mask', "-webkit-image-set('http://other.example/x.png' 1x)", false],
    ['mask', "-webkit-cross-fade(url(#a), 'http://other.example/x.png', 50%)", false],
    ['fill', 'image-set("x.png" 1x)', false],
    ['fill', 'var(--x)', false],
    ['fill', 'red/**/', false],
    ['mask', 'circle(50%)', false],
    ['transform', 'translate(1) url(#a)', false],
    ['stroke-width', 'calc(1px)', false],
  ])('%s="%s" is allowed: %s', (name, value, allowed) => {
    expect(allowedValue(name, value)).toBe(allowed)
  })

  it.each([
    ['fill', String.raw`u\72l(http://other.example/x)`],
    ['stroke', String.raw`u\72l(http://other.example/x)`],
    ['clip-path', String.raw`u\72l(http://other.example/x)`],
    ['mask', String.raw`u\rl(http://other.example/x)`],
    ['mask', "image-set('http://other.example/x.png' 1x)"],
    ['mask', "-webkit-image-set('http://other.example/x.png' 1x)"],
    ['mask', "-webkit-cross-fade(none, 'http://other.example/x.png', 50%)"],
  ])('refuses the whole icon for %s="%s", on a shape, a group or the root', (name, value) => {
    const escaped = value.replace(/"/g, '&quot;')
    expect(cleanSvgIcon(svg(`<rect width="2" height="2" ${name}="${escaped}"/>`))).toBeNull()
    expect(cleanSvgIcon(svg(`<g ${name}="${escaped}"><rect width="2" height="2"/></g>`))).toBeNull()
    expect(cleanSvgIcon(svg('<rect width="2" height="2"/>', `${name}="${escaped}"`))).toBeNull()
  })

  it.each(['fill', 'stroke', 'clip-path', 'mask', 'transform', 'stop-color'])('refuses the whole icon for an external url() in %s', (name) => {
    expect(cleanSvgIcon(svg(`<path d="M0 0h1" ${name}="url(https://evil.example/x.svg#a)"/>`))).toBeNull()
    expect(cleanSvgIcon(svg(`<path d="M0 0h1" ${name}="url(//evil.example/x.svg#a)"/>`))).toBeNull()
    expect(cleanSvgIcon(svg(`<path d="M0 0h1" ${name}="url(data:image/svg+xml,%3Csvg/%3E)"/>`))).toBeNull()
    expect(cleanSvgIcon(svg(`<path d="M0 0h1" ${name}="url(x.svg)"/>`))).toBeNull()
  })

  it('refuses an external url() with an entity or a character reference in the scheme', () => {
    expect(cleanSvgIcon(svg('<path d="M0 0h1" fill="url(&#104;ttps://evil.example/x)"/>'))).toBeNull()
  })

  it('refuses a script-like value in any kept attribute', () => {
    expect(cleanSvgIcon(svg('<path d="M0 0h1" fill="jav&#x61;script:alert(1)"/>'))).toBeNull()
    expect(cleanSvgIcon(svg('<path d="M0 0h1" fill="java\nscript:alert(1)"/>'))).toBeNull()
  })

  it('keeps a reference to a gradient in the same file', () => {
    const out = markup(svg('<defs><linearGradient id="g"><stop offset="0" stop-color="currentColor"/></linearGradient></defs><rect width="2" height="2" fill="url(#g)"/>'))
    expect(out).toContain('fill="url(#g)"')
  })
})

describe('what would draw outside the box or without end', () => {
  it('drops a transform on the root and keeps one on a shape', () => {
    const out = markup(svg('<path d="M0 0h1" transform="scale(2)"/>', 'transform="scale(200)"'))!
    expect(out.slice(0, out.indexOf('<path'))).not.toContain('transform')
    expect(out).toContain('transform="scale(2)"')
  })

  it('clips the drawing to its box', () => {
    const html = renderToStaticMarkup(renderIcon(cleanSvgIcon(svg('<path d="M0 0h1"/>'))!, 20, 'x-'))
    expect(html).toContain('overflow="hidden"')
    expect(html).toContain('style="overflow:hidden"')
  })

  it('takes no mask, clip or use from inside a mask or a clip path, so references cannot chain', () => {
    const chain = Array.from({ length: 7 }, (_, level) =>
      `<mask id="m${level}">${`<rect width="2" height="2" mask="url(#m${level + 1})" clip-path="url(#c)"/>`.repeat(8)}<g mask="url(#m${level + 1})"><use href="#g"/></g></mask>`).join('')
    const out = markup(svg(`<defs>${chain}<clipPath id="c" clip-path="url(#c)"><rect width="1" height="1" mask="url(#m0)"/><use href="#g"/></clipPath></defs><rect width="2" height="2" mask="url(#m0)" clip-path="url(#c)"/>`))!
    const defs = out.slice(out.indexOf('<defs>'), out.indexOf('</defs>'))
    expect(defs).not.toMatch(/mask="|clip-path="|<use/)
    // The reference from outside stays.
    expect(out.slice(out.indexOf('</defs>'))).toContain('mask="url(#m0)"')
  })
})

describe('a long value that does not match', () => {
  it.each(['transform', 'points', 'd', 'fill', 'viewBox'])('is judged quickly for %s', (name) => {
    const started = performance.now()
    for (const unit of ['1 ', '1,', '1.', 'e1', ' ', 'translate(1)', 'a ']) allowedValue(name, `${unit.repeat(4000 / unit.length)}!`)
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('colour', () => {
  it('fills with currentColor when the file sets no fill on its root', () => {
    expect(markup(svg('<path d="M0 0h1"/>'))).toMatch(/^<svg [^>]*fill="currentColor"/)
    expect(markup(svg('<path d="M0 0h1"/>', 'fill="none"'))).toMatch(/^<svg [^>]*fill="none"/)
  })
})

describe('renderIcon', () => {
  const icon = cleanSvgIcon(svg('<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="2" height="2" fill="url(#g)" stroke="#000" stroke-width="2"/><use href="#g"/>'))!

  it('draws an svg of the size asked, hidden from assistive technology', () => {
    const html = renderToStaticMarkup(renderIcon(icon, 20, 'x-'))
    expect(html).toMatch(/^<svg [^>]*width="20" height="20"/)
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('stroke-width="2"')
  })

  it('gives each drawing its own ids and points its references at them', () => {
    const a = renderToStaticMarkup(renderIcon(icon, 20, 'a-'))
    const b = renderToStaticMarkup(renderIcon(icon, 20, 'b-'))
    expect(a).toContain('id="a-g"')
    expect(a).toContain('fill="url(#a-g)"')
    expect(a).toContain('href="#a-g"')
    expect(b).toContain('id="b-g"')
    expect(b).not.toContain('a-g')
  })

  it('leaves a colour that starts with # alone, whether or not it could be read as an id', () => {
    const colours = cleanSvgIcon(svg('<rect width="2" height="2" fill="#fff" stroke="#e11d48"/><circle r="1" fill="#000"/><stop stop-color="#abc"/>'))!
    const html = renderToStaticMarkup(renderIcon(colours, 20, 'a-'))
    for (const colour of ['fill="#fff"', 'stroke="#e11d48"', 'fill="#000"', 'stop-color="#abc"']) expect(html).toContain(colour)
    expect(html).not.toContain('#a-')
  })
})
