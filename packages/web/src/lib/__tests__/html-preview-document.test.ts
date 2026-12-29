import { describe, expect, it } from 'vitest'
import { HTML_PREVIEW_CSP, htmlPreviewDocument } from '@/lib/html-preview-document'

const HEAD = `<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`
const REMOTE = 'http://example.test'

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')

/** Every element of `root`, the contents of its templates included. */
function everyElement(root: ParentNode): Element[] {
  const elements = Array.from(root.querySelectorAll('*'))
  return elements.concat(elements.flatMap((element) => (element instanceof HTMLTemplateElement ? everyElement(element.content) : [])))
}

/**
 * What would still reach `REMOTE` with no click once the frame parses `doc`, read independently of the cleaning: any
 * attribute naming it, except a link's `href` and text a reader sees; any element of the page's own that our head
 * does not account for; and any `<noscript>`, which a parser that assumes script is on (a browser's preload scanner,
 * say) reads as raw text, so markup inside an attribute in it would be a tag to that parser.
 */
function leftovers(doc: string): string[] {
  const parsed = parse(doc)
  const found: string[] = []
  const ours = Array.from(parsed.head.children).slice(0, 3)
  for (const element of everyElement(parsed)) {
    if (ours.includes(element)) continue
    if (['link', 'base', 'noscript'].includes(element.localName)) found.push(element.localName)
    if (element.localName === 'meta' && (element.hasAttribute('http-equiv') || element.getAttribute('name') === 'referrer')) found.push(element.outerHTML)
    for (const attribute of Array.from(element.attributes)) {
      const isLinkHref = attribute.localName === 'href' && ['a', 'area'].includes(element.localName)
      const isText = ['title', 'alt'].includes(attribute.localName)
      if (!isLinkHref && !isText && attribute.value.includes(REMOTE)) found.push(`${element.localName}[${attribute.name}]`)
      if (['srcdoc', 'referrerpolicy'].includes(attribute.localName)) found.push(`${element.localName}[${attribute.name}]`)
    }
  }
  return found
}

describe('the preview document', () => {
  it('puts our head first, in order and in the head, whatever the file begins with', () => {
    expect(htmlPreviewDocument('<p>a</p>')).toBe(`${HEAD}<p>a</p>`)
    // A character the HTML parser does not take for whitespace before the file's own doctype would, were our head
    // placed after that doctype, push it into the body, where a browser ignores it.
    for (const lead of ['\u00A0', '\u2003', '\u2028', '\u3000', '\uFEFF', ' \n\t', '<!-- c -->', '<?xml version="1.0"?>']) {
      const doc = htmlPreviewDocument(`${lead}<!DOCTYPE html><html><body>x<img srcset="${REMOTE}/a 1x"></body></html>`)
      expect(doc.startsWith('<!doctype html>'), JSON.stringify(lead)).toBe(true)
      const head = Array.from(parse(doc).head.children).slice(0, 3).map((element) => element.outerHTML).join('')
      expect(head, JSON.stringify(lead)).toBe(HEAD.slice('<!doctype html>'.length))
      expect(leftovers(doc), JSON.stringify(lead)).toEqual([])
    }
  })

  it('frames a page with nothing to remove as written', () => {
    const text = '<style>p{color:red}</style><img src="data:image/png;base64,AA=="><p>é</p><a href="https://example.test/x">x</a><svg><use href="#d"/></svg>'
    expect(htmlPreviewDocument(text)).toBe(HEAD + text)
  })

  it('removes every hint, stylesheet, icon, base and head of the page\u2019s own', () => {
    const rels = ['dns-prefetch', 'preconnect', 'prefetch', 'prerender', 'preload', 'modulepreload', 'icon', 'manifest', 'stylesheet']
    const page = [
      ...rels.map((rel) => `<link rel="${rel}" href="${REMOTE}/${rel}">`),
      `<base href="${REMOTE}/">`,
      `<meta http-equiv="refresh" content="0;url=${REMOTE}/refresh">`,
      '<meta http-equiv="x-dns-prefetch-control" content="on">',
      '<meta http-equiv="Content-Security-Policy" content="img-src *">',
      '<meta name="referrer" content="unsafe-url">',
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width">',
      `<body><p>kept</p><link rel="preconnect" href="${REMOTE}/in-body"></body>`,
    ].join('')
    const doc = htmlPreviewDocument(page)
    expect(leftovers(doc)).toEqual([])
    const parsed = parse(doc)
    expect(parsed.querySelectorAll('link')).toHaveLength(0)
    expect(parsed.querySelectorAll('base')).toHaveLength(0)
    expect(parsed.querySelector('meta[charset]')).not.toBeNull()
    expect(parsed.querySelector('meta[name="viewport"]')).not.toBeNull()
    expect(parsed.querySelector('p')?.textContent).toBe('kept')
  })

  it('strips every address that loads with no click, and keeps data addresses and links', () => {
    const page = [
      `<img id="i" src="${REMOTE}/img" srcset="${REMOTE}/a 1x, ${REMOTE}/b 2x" alt="remote">`,
      '<img id="d" src="data:image/gif;base64,R0lGOD" srcset="data:image/gif;base64,R0lGOD 2x">',
      `<img id="mixed" srcset="data:image/gif;base64,R0lGOD 1x, ${REMOTE}/c 2x">`,
      `<picture><source id="s" srcset="${REMOTE}/source"><img src="data:image/gif;base64,R0lGOD"></picture>`,
      `<link rel="preload" as="image" imagesrcset="${REMOTE}/hint 1x">`,
      `<video id="v" poster="${REMOTE}/poster" src="${REMOTE}/video"><track src="${REMOTE}/track"></video>`,
      `<audio src=" \t${REMOTE}/audio"></audio><input type="image" src="${REMOTE}/input">`,
      `<object data="${REMOTE}/object"></object><embed src="${REMOTE}/embed">`,
      `<iframe src="${REMOTE}/frame"></iframe><iframe srcdoc="<img srcset=${REMOTE}/nested>"></iframe>`,
      `<table background="${REMOTE}/table"><tr><td background="${REMOTE}/td">t</td></tr></table>`,
      `<form action="${REMOTE}/form"><button formaction="${REMOTE}/formaction">go</button></form>`,
      `<a id="a" href="${REMOTE}/page" ping="${REMOTE}/ping" referrerpolicy="unsafe-url">link</a>`,
      `<map><area href="${REMOTE}/area" ping="${REMOTE}/areaping"></map>`,
      `<svg><image href="${REMOTE}/svgimage"/><image xlink:href="${REMOTE}/xlink"/><use href="${REMOTE}/use.svg#x"/><use href="#ok"/><a href="${REMOTE}/svglink"><text>t</text></a><feImage href="${REMOTE}/fe"/></svg>`,
      `<script src="${REMOTE}/script.js"></script>`,
    ].join('')
    const doc = htmlPreviewDocument(page)
    expect(leftovers(doc)).toEqual([])
    const parsed = parse(doc)
    expect(parsed.getElementById('i')?.getAttribute('alt')).toBe('remote')
    expect(parsed.getElementById('d')?.getAttribute('src')).toBe('data:image/gif;base64,R0lGOD')
    expect(parsed.getElementById('d')?.getAttribute('srcset')).toBe('data:image/gif;base64,R0lGOD 2x')
    expect(parsed.getElementById('mixed')?.hasAttribute('srcset')).toBe(false)
    expect(parsed.getElementById('a')?.getAttribute('href')).toBe(`${REMOTE}/page`)
    expect(parsed.querySelector('area')?.getAttribute('href')).toBe(`${REMOTE}/area`)
    expect(parsed.querySelector('svg a')?.getAttribute('href')).toBe(`${REMOTE}/svglink`)
    expect(parsed.querySelector('use[href="#ok"]')).not.toBeNull()
  })

  it('points in-page links at the page, keeps absolute ones, and unlinks relative ones', () => {
    const parsed = parse(htmlPreviewDocument([
      '<a id="frag" href="#results">r</a>',
      '<a id="spaced" href=" #top ">t</a>',
      '<svg><a id="svgfrag" href="#results"><text>t</text></a></svg>',
      `<a id="abs" href="${REMOTE}/page">a</a>`,
      '<a id="mail" href="mailto:someone@example.test">m</a>',
      '<a id="rel" href="other.html">o</a>',
      '<a id="query" href="?x=1">q</a>',
      '<a id="root" href="/x">s</a>',
      '<a id="empty" href="">e</a>',
      '<svg><a id="svgrel" href="other.svg"><text>t</text></a></svg>',
    ].join('')))
    // An in-page link would resolve against the app's address in a srcdoc frame: it points at the page itself instead.
    expect(parsed.getElementById('frag')?.getAttribute('href')).toBe('about:srcdoc#results')
    expect(parsed.getElementById('spaced')?.getAttribute('href')).toBe('about:srcdoc#top')
    expect(parsed.getElementById('svgfrag')?.getAttribute('href')).toBe('about:srcdoc#results')
    expect(parsed.getElementById('abs')?.getAttribute('href')).toBe(`${REMOTE}/page`)
    expect(parsed.getElementById('mail')?.getAttribute('href')).toBe('mailto:someone@example.test')
    for (const id of ['rel', 'query', 'root', 'empty', 'svgrel']) expect(parsed.getElementById(id)?.hasAttribute('href'), id).toBe(false)
    expect(parsed.getElementById('rel')?.textContent).toBe('o')
  })

  it('reads a data address as the URL parser does, and does not take a look-alike for one', () => {
    const doc = htmlPreviewDocument([
      '<img id="tabbed" src="da\tta:image/gif;base64,R0lGOD">',
      '<img id="upper" src="  DATA:image/gif;base64,R0lGOD">',
      `<img id="late" src="${REMOTE}/data:x">`,
      `<img id="javascript" src="javascript:data:x">`,
    ].join(''))
    const parsed = parse(doc)
    expect(parsed.getElementById('tabbed')?.hasAttribute('src')).toBe(true)
    expect(parsed.getElementById('upper')?.hasAttribute('src')).toBe(true)
    expect(parsed.getElementById('late')?.hasAttribute('src')).toBe(false)
    expect(parsed.getElementById('javascript')?.hasAttribute('src')).toBe(false)
  })

  it('unwraps noscript, keeping what it holds', () => {
    const doc = htmlPreviewDocument('<noscript><p id="fallback">no script</p></noscript>')
    const parsed = parse(doc)
    expect(parsed.querySelector('noscript')).toBeNull()
    expect(parsed.getElementById('fallback')?.textContent).toBe('no script')
  })

  it('cleans the contents of templates, nested ones too', () => {
    const doc = htmlPreviewDocument(`<template><img srcset="${REMOTE}/t1 1x"><template><link rel="preconnect" href="${REMOTE}/t2"></template></template>`)
    expect(leftovers(doc)).toEqual([])
  })

  it('leaves nothing for the frame to fetch even from markup that parses differently once serialised', () => {
    const tricky = [
      `<svg></p><style><a id="</style><img srcset=${REMOTE}/m1>">`,
      `<math><mtext><table><mglyph><style><img srcset=${REMOTE}/m2>`,
      `<noscript><p title="</noscript><img srcset=${REMOTE}/m3>"></noscript>`,
      `<form><math><mtext></form><form><mglyph><style></math><img srcset=${REMOTE}/m4>`,
      `<svg><foreignObject><p><link rel=preconnect href=${REMOTE}/m5></foreignObject></svg>`,
      `<table><link rel=preconnect href=${REMOTE}/m6><tr><td><img srcset=${REMOTE}/m7></table>`,
      `<select><template><img srcset=${REMOTE}/m8></template></select>`,
      `<frameset><frame src=${REMOTE}/m9></frameset>`,
    ]
    for (const page of tricky) expect(leftovers(htmlPreviewDocument(page)), page).toEqual([])
  })

  it('bars script, the network, frames, forms and a base address, and allows only inline styles and data pictures', () => {
    const directives = Object.fromEntries(HTML_PREVIEW_CSP.split(';').map((part) => { const [name, ...values] = part.trim().split(/\s+/); return [name, values.join(' ')] }))
    expect(directives['default-src']).toBe("'none'")
    expect(directives['script-src']).toBe("'none'")
    expect(directives['img-src']).toBe('data:')
    expect(directives['style-src']).toBe("'unsafe-inline'")
    for (const name of ['base-uri', 'form-action', 'frame-src', 'object-src']) expect(directives[name], name).toBe("'none'")
    expect(HTML_PREVIEW_CSP).not.toMatch(/https?:|\*|'unsafe-eval'|blob:|'self'/)
    expect(HTML_PREVIEW_CSP).not.toContain('"')
  })
})
