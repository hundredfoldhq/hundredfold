import { describe, expect, it } from 'vitest'
import { gatewayFileKind, HTML_PREVIEW_CSP, htmlPreviewDocument } from '@/lib/gateway-file-kind'

describe('the kind of an HTML file', () => {
  it('is html by its type, by its extension when the type says nothing, and by its extension under a text type', () => {
    expect(gatewayFileKind('text/html; charset=utf-8', 'x')).toBe('html')
    expect(gatewayFileKind('application/xhtml+xml', 'x')).toBe('html')
    expect(gatewayFileKind('', 'page.html')).toBe('html')
    expect(gatewayFileKind('application/octet-stream', 'PAGE.HTM')).toBe('html')
    expect(gatewayFileKind('text/plain', 'page.html')).toBe('html')
  })

  it('leaves every other kind as it was', () => {
    expect(gatewayFileKind('text/plain', 'a.txt')).toBe('text')
    expect(gatewayFileKind('text/css', 'a.css')).toBe('text')
    expect(gatewayFileKind('application/json', 'a.json')).toBe('text')
    expect(gatewayFileKind('text/markdown', 'a.md')).toBe('markdown')
    expect(gatewayFileKind('image/svg+xml', 'a.svg')).toBe('image')
    expect(gatewayFileKind('image/png', 'page.html')).toBe('image')
    expect(gatewayFileKind('application/pdf', 'a.pdf')).toBe('file')
    expect(gatewayFileKind('application/octet-stream', 'a.bin')).toBe('file')
  })
})

describe('the preview document', () => {
  const policy = (doc: string) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(doc)?.[1]

  it('puts the policy first, in the head of a document of its own, whatever the file begins with', () => {
    const start = '<!doctype html><meta http-equiv="Content-Security-Policy"'
    expect(htmlPreviewDocument('<p>a</p>').startsWith(start)).toBe(true)
    // A character the HTML parser does not take for whitespace before the file's own doctype would, were the policy
    // placed after that doctype, push the policy into the body, where a browser ignores it.
    for (const lead of ['\u00A0', '\u2003', '\u2028', '\u3000', '\uFEFF', ' \n\t', '<!-- c -->', '<?xml version="1.0"?>']) {
      const doc = htmlPreviewDocument(`${lead}<!DOCTYPE html><html><body>x</body></html>`)
      expect(doc.startsWith(start), JSON.stringify(lead)).toBe(true)
      expect(doc.indexOf('<meta'), JSON.stringify(lead)).toBe('<!doctype html>'.length)
      expect(doc.endsWith(`${lead}<!DOCTYPE html><html><body>x</body></html>`), JSON.stringify(lead)).toBe(true)
      expect(policy(doc)).toBe(HTML_PREVIEW_CSP)
    }
  })

  it('keeps the file text whole and in order', () => {
    const text = '<style>p{color:red}</style><img src="data:image/png;base64,AA=="><p>é</p>'
    expect(htmlPreviewDocument(text).endsWith(text)).toBe(true)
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
