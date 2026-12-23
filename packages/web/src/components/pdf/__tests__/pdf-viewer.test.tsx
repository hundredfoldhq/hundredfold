import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PdfViewer, pdfKeyAction } from '@/components/pdf/pdf-viewer'
import { fakeDoc, liveCanvases, sizeScroller } from './fake-pdf'

let unsize: () => void
beforeEach(() => { unsize = sizeScroller(800, 700) })
afterEach(() => { unsize(); vi.restoreAllMocks() })

const scroller = () => screen.getByTestId('gateway-file-pdf-scroller')
const pageNumber = () => (screen.getByTestId('gateway-file-pdf-page-input') as HTMLInputElement).value
const mountedPages = () => screen.queryAllByTestId('pdf-page').map((page) => Number(page.getAttribute('data-page')))

function open(numPages: number, sizeOf?: Parameters<typeof fakeDoc>[1], options?: Parameters<typeof fakeDoc>[2]) {
  const fake = fakeDoc(numPages, sizeOf, options)
  const onFirstDrawn = vi.fn()
  const onPageError = vi.fn()
  const view = render(<PdfViewer doc={fake.doc} name="spec.pdf" onFirstDrawn={onFirstDrawn} onPageError={onPageError} />)
  return { ...fake, onFirstDrawn, onPageError, ...view }
}

async function scrollTo(top: number) {
  scroller().scrollTop = top
  fireEvent.scroll(scroller())
  await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))) })
}

describe('the PDF viewer draws the pages in view', () => {
  it('fits page 1 to the width of the view, says it has drawn, and sizes the pages after it from the first', async () => {
    const { onFirstDrawn, getPage } = open(5)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalledTimes(1))
    const first = screen.getAllByTestId('pdf-page')[0]
    expect(first.style.width).toBe('784px')
    expect(first.style.height).toBe(`${Math.round(784 * 800 / 600)}px`)
    expect(getPage).toHaveBeenCalledWith(1)
    expect(liveCanvases().length).toBeGreaterThan(0)
  })

  it('draws a page at no more than the cap wide on a wide screen', async () => {
    unsize()
    unsize = sizeScroller(1800, 900)
    const { onFirstDrawn } = open(3)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    expect(screen.getAllByTestId('pdf-page')[0].style.width).toBe('1100px')
  })

  it('shows a rotated page in the proportions it is drawn in, and corrects the placeholder when the page loads', async () => {
    // Page 1 is portrait, page 3 (once it loads) is landscape: its box follows its own proportions.
    const { onFirstDrawn } = open(3, (page) => (page === 3 ? [800, 600] : [600, 800]))
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    await scrollTo(2500)
    await waitFor(() => expect(screen.getByRole('img', { name: 'Page 3 of 3' }).style.height).toBe(`${Math.round(784 * 600 / 800)}px`))
  })

  it('reports a page that cannot be drawn: the page says so, and the viewer is told which one', async () => {
    const fake = fakeDoc(3, undefined, { firstPageError: Object.assign(new Error('bad'), { name: 'InvalidPDFException' }) })
    const onPageError = vi.fn()
    render(<PdfViewer doc={fake.doc} name="a.pdf" onFirstDrawn={() => {}} onPageError={onPageError} />)
    await waitFor(() => expect(onPageError).toHaveBeenCalledWith(0, expect.objectContaining({ name: 'InvalidPDFException' })))
    expect(await screen.findByText("This page couldn't be drawn.")).toBeTruthy()
  })
})

describe('a long PDF keeps a bounded number of live canvases', () => {
  it('holds canvases for a handful of pages of 1,000, wherever it is scrolled, and asks for only those pages', async () => {
    const { getPage, onFirstDrawn } = open(1000)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    const pageHeight = Math.round(784 * 800 / 600)
    let most = 0
    for (const page of [0, 1, 2, 40, 41, 499, 500, 998, 999, 3, 0]) {
      await scrollTo(page * (pageHeight + 12))
      await waitFor(() => expect(mountedPages().length).toBeGreaterThan(0))
      most = Math.max(most, mountedPages().length, liveCanvases().length)
    }
    expect(most).toBeLessThanOrEqual(6)
    expect(document.querySelectorAll('canvas').length).toBeLessThanOrEqual(6)
    // Pages are asked for as they come into reach, never all up front.
    expect(getPage.mock.calls.length).toBeLessThan(60)
  })

  it('gives back the pixels of every canvas a page scrolled away from, and stops its render', async () => {
    const { renders, onFirstDrawn } = open(1000, undefined, { hang: true })
    await waitFor(() => expect(renders.length).toBeGreaterThan(0))
    expect(onFirstDrawn).not.toHaveBeenCalled()
    const before = [...renders]
    await scrollTo(400_000)
    await waitFor(() => expect(mountedPages()[0]).toBeGreaterThan(300))
    expect(before.every((render) => render.cancelled)).toBe(true)
    expect(before.every((render) => render.canvas.width === 0 && render.canvas.height === 0)).toBe(true)
  })

  it('releases every canvas when the viewer goes away', async () => {
    const { renders, unmount, onFirstDrawn } = open(20)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    expect(liveCanvases().length).toBeGreaterThan(0)
    unmount()
    expect(renders.every((render) => render.canvas.width === 0)).toBe(true)
    expect(document.querySelectorAll('canvas')).toHaveLength(0)
  })

  it('caps the canvas a page is drawn into, whatever the zoom', async () => {
    const { renders, onFirstDrawn } = open(2)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    for (let step = 0; step < 6; step++) fireEvent.click(screen.getByTestId('gateway-file-pdf-zoom-in'))
    await waitFor(() => expect(screen.getByTestId('gateway-file-pdf-zoom').textContent).toBe('400%'))
    await waitFor(() => expect(renders.some((render) => render.width > 2000)).toBe(true), { timeout: 3000 })
    for (const render of renders) expect(render.width * render.height).toBeLessThanOrEqual(8_000_000 * 1.001)
  })
})

describe('the keyboard', () => {
  it('goes to the view once the first page has drawn, so the page keys work with no click first', async () => {
    const { onFirstDrawn } = open(3)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    expect(document.activeElement).toBe(scroller())
  })

  it('stays with whatever else has focus, such as a composer beside a tab', async () => {
    const composer = document.createElement('textarea')
    document.body.append(composer)
    composer.focus()
    const { onFirstDrawn } = open(3)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    expect(document.activeElement).toBe(composer)
    composer.remove()
  })
})

describe('moving between pages', () => {
  it('shows the current page of the total, and follows the scroll', async () => {
    open(12)
    await waitFor(() => expect(pageNumber()).toBe('1'))
    expect(screen.getByTestId('gateway-file-pdf-controls').textContent).toContain('/ 12')
    const pageHeight = Math.round(784 * 800 / 600)
    await scrollTo(5 * (pageHeight + 12))
    await waitFor(() => expect(pageNumber()).toBe('6'))
  })

  it('jumps to a typed page on Enter, clamps one past either end, and ignores what is not a number', async () => {
    open(12)
    const field = await screen.findByTestId('gateway-file-pdf-page-input')
    const type = (text: string) => { fireEvent.change(field, { target: { value: text } }); fireEvent.keyDown(field, { key: 'Enter' }) }
    type('7')
    await waitFor(() => expect(pageNumber()).toBe('7'))
    expect(scroller().scrollTop).toBeGreaterThan(0)
    type('999')
    await waitFor(() => expect(pageNumber()).toBe('12'))
    type('0')
    await waitFor(() => expect(pageNumber()).toBe('1'))
    expect(scroller().scrollTop).toBeLessThan(20)
    type('abc')
    await waitFor(() => expect(pageNumber()).toBe('1'))
  })

  it('does not jump while typing, and Escape drops what was typed', async () => {
    open(12)
    const field = (await screen.findByTestId('gateway-file-pdf-page-input')) as HTMLInputElement
    fireEvent.change(field, { target: { value: '9' } })
    expect(field.value).toBe('9')
    expect(scroller().scrollTop).toBe(0)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(field.value).toBe('1')
  })

  it('steps with the buttons, which stop at the first and last page', async () => {
    open(3)
    const prev = (await screen.findByTestId('gateway-file-pdf-prev')) as HTMLButtonElement
    const next = screen.getByTestId('gateway-file-pdf-next') as HTMLButtonElement
    expect(prev.disabled).toBe(true)
    fireEvent.click(next)
    await waitFor(() => expect(pageNumber()).toBe('2'))
    fireEvent.click(next)
    await waitFor(() => expect(pageNumber()).toBe('3'))
    expect(next.disabled).toBe(true)
    fireEvent.click(prev)
    await waitFor(() => expect(pageNumber()).toBe('2'))
  })

  it('moves a page on PageDown and PageUp, and to the ends on End and Home, while the view has focus', async () => {
    open(8)
    await screen.findByTestId('gateway-file-pdf-page-input')
    scroller().focus()
    fireEvent.keyDown(scroller(), { key: 'PageDown' })
    await waitFor(() => expect(pageNumber()).toBe('2'))
    fireEvent.keyDown(scroller(), { key: 'PageUp' })
    await waitFor(() => expect(pageNumber()).toBe('1'))
    fireEvent.keyDown(scroller(), { key: 'End' })
    await waitFor(() => expect(pageNumber()).toBe('8'))
    fireEvent.keyDown(scroller(), { key: 'Home' })
    await waitFor(() => expect(pageNumber()).toBe('1'))
  })

  it('leaves the arrow keys, modified keys and keys typed in the page field alone', async () => {
    open(8)
    const field = await screen.findByTestId('gateway-file-pdf-page-input')
    for (const key of ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft']) {
      expect(fireEvent.keyDown(scroller(), { key })).toBe(true)
    }
    expect(fireEvent.keyDown(scroller(), { key: '-', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(field, { key: 'PageDown' })).toBe(true)
    expect(fireEvent.keyDown(field, { key: '+' })).toBe(true)
    expect(screen.getByTestId('gateway-file-pdf-zoom').textContent).toBe('100%')
    expect(pageNumber()).toBe('1')
  })
})

describe('zooming', () => {
  it('steps from fit through 125% and back, with 50% and 400% as the ends, and fit width puts it back', async () => {
    open(3)
    const zoom = () => screen.getByTestId('gateway-file-pdf-zoom').textContent
    const out = await screen.findByTestId('gateway-file-pdf-zoom-out')
    const inn = screen.getByTestId('gateway-file-pdf-zoom-in')
    const fit = screen.getByTestId('gateway-file-pdf-zoom-fit') as HTMLButtonElement
    expect(zoom()).toBe('100%')
    expect(fit.disabled).toBe(true)
    fireEvent.click(inn)
    expect(zoom()).toBe('125%')
    expect(screen.getAllByTestId('pdf-page')[0].style.width).toBe(`${Math.round(784 * 1.25)}px`)
    fireEvent.click(fit)
    expect(zoom()).toBe('100%')
    for (let i = 0; i < 10; i++) fireEvent.click(out)
    expect(zoom()).toBe('50%')
    expect((out as HTMLButtonElement).disabled).toBe(true)
    for (let i = 0; i < 20; i++) fireEvent.click(inn)
    expect(zoom()).toBe('400%')
    expect((inn as HTMLButtonElement).disabled).toBe(true)
  })

  it('zooms on + and - and fits on 0 while the view has focus', async () => {
    open(3)
    await screen.findByTestId('gateway-file-pdf-page-input')
    scroller().focus()
    fireEvent.keyDown(scroller(), { key: '+' })
    expect(screen.getByTestId('gateway-file-pdf-zoom').textContent).toBe('125%')
    fireEvent.keyDown(scroller(), { key: '=' })
    expect(screen.getByTestId('gateway-file-pdf-zoom').textContent).toBe('150%')
    fireEvent.keyDown(scroller(), { key: '-' })
    expect(screen.getByTestId('gateway-file-pdf-zoom').textContent).toBe('125%')
    fireEvent.keyDown(scroller(), { key: '0' })
    expect(screen.getByTestId('gateway-file-pdf-zoom').textContent).toBe('100%')
  })

  it('redraws the visible pages at the new size once the zoom has settled, not at every step', async () => {
    const { renders, onFirstDrawn } = open(2)
    await waitFor(() => expect(onFirstDrawn).toHaveBeenCalled())
    const before = renders.length
    fireEvent.click(screen.getByTestId('gateway-file-pdf-zoom-in'))
    fireEvent.click(screen.getByTestId('gateway-file-pdf-zoom-in'))
    expect(renders.length).toBe(before)
    await waitFor(() => expect(renders.length).toBeGreaterThan(before), { timeout: 3000 })
    expect(Math.max(...renders.map((render) => render.width))).toBeGreaterThanOrEqual(784 * 1.5 - 1)
  })
})

describe('what a key does', () => {
  it('maps the keys the view hears and no others', () => {
    expect(pdfKeyAction('PageDown', 2, 9)).toEqual({ page: 3 })
    expect(pdfKeyAction('PageDown', 9, 9)).toEqual({ page: 9 })
    expect(pdfKeyAction('PageUp', 0, 9)).toEqual({ page: 0 })
    expect(pdfKeyAction('Home', 5, 9)).toEqual({ page: 0 })
    expect(pdfKeyAction('End', 5, 9)).toEqual({ page: 9 })
    expect(pdfKeyAction('+', 0, 9)).toEqual({ zoom: 1 })
    expect(pdfKeyAction('-', 0, 9)).toEqual({ zoom: -1 })
    expect(pdfKeyAction('0', 0, 9)).toBe('fit')
    expect(pdfKeyAction('ArrowDown', 0, 9)).toBeNull()
    expect(pdfKeyAction('ArrowLeft', 0, 9)).toBeNull()
    expect(pdfKeyAction('Escape', 0, 9)).toBeNull()
  })
})
