import { describe, expect, it } from 'vitest'
import { filenameFromDisposition } from './content-filename'

describe('filenameFromDisposition', () => {
  it('reads a quoted or a bare name', () => {
    expect(filenameFromDisposition('attachment; filename="a; b.png"; size=2')).toBe('a; b.png')
    expect(filenameFromDisposition('attachment; filename=a.png; size=2')).toBe('a.png')
  })

  it('takes no name from inside another value, and says when there is none', () => {
    expect(filenameFromDisposition('form-data; name="x; filename=no"; filename=yes.txt')).toBe('yes.txt')
    expect(filenameFromDisposition('inline')).toBeUndefined()
  })
})
