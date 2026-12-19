import { describe, expect, it } from 'vitest'
import { gatewayFileKind } from '@/lib/gateway-file-kind'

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
