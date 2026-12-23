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
    expect(gatewayFileKind('application/zip', 'a.zip')).toBe('file')
    expect(gatewayFileKind('application/octet-stream', 'a.bin')).toBe('file')
  })
})

describe('the kind of a PDF', () => {
  it('is pdf by either type it goes by, and by its name when the type says nothing', () => {
    expect(gatewayFileKind('application/pdf', 'report')).toBe('pdf')
    expect(gatewayFileKind('application/pdf; charset=binary', 'report')).toBe('pdf')
    expect(gatewayFileKind('application/x-pdf', 'report')).toBe('pdf')
    expect(gatewayFileKind('', 'report.pdf')).toBe('pdf')
    expect(gatewayFileKind('application/octet-stream', 'REPORT.PDF')).toBe('pdf')
    expect(gatewayFileKind(null, 'report.pdf')).toBe('pdf')
  })

  it('goes by the type when the type says something else: a .pdf served as a picture is a picture', () => {
    expect(gatewayFileKind('image/png', 'scan.pdf')).toBe('image')
    expect(gatewayFileKind('text/plain', 'notes.pdf')).toBe('text')
    expect(gatewayFileKind('application/zip', 'bundle.pdf')).toBe('file')
  })

  it('is not a PDF by a name that only ends in the letters', () => {
    expect(gatewayFileKind('', 'pdf')).toBe('file')
    expect(gatewayFileKind('application/octet-stream', 'report.pdf.exe')).toBe('file')
  })
})
