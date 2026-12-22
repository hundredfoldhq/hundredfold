import { describe, expect, it } from 'vitest'
import { PdfSourceError, isCancellation, pdfFailureOf } from '@/lib/pdf/pdf-failure'

const named = (name: string) => Object.assign(new Error(name), { name })

describe('why a PDF is not shown', () => {
  it('says it is password-protected, and offers no password prompt', () => {
    expect(pdfFailureOf(named('PasswordException'))).toEqual({ kind: 'password', reason: 'This PDF is password-protected.' })
  })

  it('says it could not be read for a file that is not a PDF or is broken', () => {
    for (const name of ['InvalidPDFException', 'FormatError', 'MissingPDFException', 'SomethingElse']) {
      expect(pdfFailureOf(named(name))).toEqual({ kind: 'unreadable', reason: "This PDF couldn't be read." })
    }
    expect(pdfFailureOf('not even an error').kind).toBe('unreadable')
  })

  it('keeps the kind a byte source gave: too large, or the network', () => {
    expect(pdfFailureOf(new PdfSourceError('too-large'))).toEqual({ kind: 'too-large', reason: 'This PDF is too large to open here.' })
    expect(pdfFailureOf(new PdfSourceError('network')).kind).toBe('network')
  })

  it('tells a cancelled request or render from a failure', () => {
    expect(isCancellation(named('AbortError'))).toBe(true)
    expect(isCancellation(named('RenderingCancelledException'))).toBe(true)
    expect(isCancellation(named('PasswordException'))).toBe(false)
    expect(isCancellation(new PdfSourceError('network'))).toBe(false)
  })
})
