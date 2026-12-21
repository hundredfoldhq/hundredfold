import { describe, expect, it, vi } from 'vitest'

const order = vi.hoisted(() => [] as string[])
vi.mock('@/lib/pdf/install-polyfills', () => { order.push('polyfills'); return {} })
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs', () => { order.push('library'); return {} })

describe('the pdf.js worker entry', () => {
  it('installs the polyfills before the library registers its message handler', async () => {
    await import('@/lib/pdf/pdf-worker')
    expect(order).toEqual(['polyfills', 'library'])
  })
})
