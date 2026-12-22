import { describe, expect, it, vi } from 'vitest'

const order = vi.hoisted(() => [] as string[])
vi.mock('@/lib/pdf/install-polyfills', () => { order.push('polyfills'); return {} })
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs', () => { order.push('library'); return {} })

describe('the pdf.js worker entry', () => {
  it('installs the polyfills before the library registers its message handler', async () => {
    await import('@/lib/pdf/pdf-worker')
    expect(order).toEqual(['polyfills', 'library'])
  })

  it('answers a ping from the page with the same number, and ignores every other message', async () => {
    await import('@/lib/pdf/pdf-worker')
    const post = vi.spyOn(self, 'postMessage').mockImplementation(() => {})
    self.dispatchEvent(new MessageEvent('message', { data: { hundredfoldPing: 7 } }))
    self.dispatchEvent(new MessageEvent('message', { data: { sourceName: 'main', targetName: 'worker' } }))
    expect(post.mock.calls).toEqual([[{ hundredfoldPong: 7 }]])
    post.mockRestore()
  })
})
