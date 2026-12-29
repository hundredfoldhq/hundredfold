import { vi, type Mock } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist'

export interface FakeRender { page: number; width: number; height: number; cancelled: boolean; canvas: HTMLCanvasElement }

/** A document of `numPages` pages of `sizeOf(page)` points (600 by 800 by default), drawing nothing, that records what was asked of it. */
export function fakeDoc(numPages: number, sizeOf: (page: number) => readonly [number, number] = () => [600, 800], { hang = false, firstPageError }: { hang?: boolean; firstPageError?: Error } = {}): { doc: PDFDocumentProxy; getPage: Mock<(number: number) => Promise<unknown>>; renders: FakeRender[] } {
  const renders: FakeRender[] = []
  const getPage = vi.fn(async (number: number) => {
    const [width, height] = sizeOf(number)
    return {
      getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
      render: ({ canvas, viewport }: { canvas: HTMLCanvasElement; viewport: { width: number; height: number } }) => {
        const record: FakeRender = { page: number, width: viewport.width, height: viewport.height, cancelled: false, canvas }
        renders.push(record)
        if (firstPageError && number === 1) return { promise: Promise.reject(firstPageError), cancel: () => {} }
        const cancelledError = () => Object.assign(new Error('cancelled'), { name: 'RenderingCancelledException' })
        let cancel = () => { record.cancelled = true }
        // A render that is still going when it is cancelled rejects, as pdf.js's does; one that "hangs" does until then.
        const promise = new Promise<void>((resolve, reject) => {
          if (hang) cancel = () => { record.cancelled = true; reject(cancelledError()) }
          else queueMicrotask(() => (record.cancelled ? reject(cancelledError()) : resolve()))
        })
        return { promise, cancel: () => cancel() }
      },
      cleanup: vi.fn(),
    }
  })
  const doc = { numPages, getPage, destroy: vi.fn() } as unknown as PDFDocumentProxy
  return { doc, getPage, renders }
}

/** The canvases that are drawn and hold pixels: in the page, and not released (a released canvas has no size). */
export function liveCanvases(): HTMLCanvasElement[] {
  return [...document.querySelectorAll('canvas')].filter((canvas) => canvas.width > 0 && canvas.height > 0)
}

/**
 * jsdom has no layout: say how big the PDF's scrolling area is, and let its scroll position be set. Returns what to call to put it back.
 */
export function sizeScroller(width: number, height: number): () => void {
  const widthGet = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.testid === 'gateway-file-pdf-scroller' ? width : 0 })
  const heightGet = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.testid === 'gateway-file-pdf-scroller' ? height : 0 })
  return () => { widthGet.mockRestore(); heightGet.mockRestore() }
}
