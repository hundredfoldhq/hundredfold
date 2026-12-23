import { describe, expect, it } from 'vitest'
import { MAX_CANVAS_PIXELS, MAX_FIT_WIDTH, PAGE_GAP, PAGE_GUTTER, backingScale, clampPage, currentPageOf, fitWidth, pageAt, pageOffsets, stepZoom, windowOf } from '@/lib/pdf/page-geometry'

describe('fitting a page to the view', () => {
  it('takes the view\'s width less its gutters, and no more than the cap on a wide screen', () => {
    expect(fitWidth(390)).toBe(390 - 2 * PAGE_GUTTER)
    expect(fitWidth(1440)).toBe(MAX_FIT_WIDTH)
    expect(fitWidth(0)).toBeGreaterThan(0)
  })
})

describe('zoom steps', () => {
  it('goes up and down the steps from fit, and stops at 50% and 400%', () => {
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(1, -1)).toBe(0.75)
    expect(stepZoom(0.5, -1)).toBe(0.5)
    expect(stepZoom(4, 1)).toBe(4)
    let zoom = 1
    for (let i = 0; i < 20; i++) zoom = stepZoom(zoom, 1)
    expect(zoom).toBe(4)
  })

  it('moves to the next step from a value between steps', () => {
    expect(stepZoom(1.1, 1)).toBe(1.25)
    expect(stepZoom(1.1, -1)).toBe(1)
  })
})

describe('the canvas a page is drawn into', () => {
  it('uses the device ratio up to 2, and never more', () => {
    expect(backingScale(400, 600, 1)).toBe(1)
    expect(backingScale(400, 600, 2)).toBe(2)
    expect(backingScale(400, 600, 3)).toBe(2)
    expect(backingScale(400, 600, 0)).toBe(1)
  })

  it('is lowered for a page too big to hold at that ratio, so a canvas never passes the area cap', () => {
    for (const [width, height] of [[1100, 1450], [4400, 5800], [8000, 10000]]) {
      const ratio = backingScale(width, height, 2)
      expect(width * ratio * (height * ratio)).toBeLessThanOrEqual(MAX_CANVAS_PIXELS * 1.0001)
    }
    expect(backingScale(4400, 5800, 2)).toBeLessThan(1)
  })
})

describe('laying pages out', () => {
  const heights = [100, 100, 300, 100]
  const offsets = pageOffsets(heights)

  it('stacks the pages with a gap between and a gutter at each end, the total last', () => {
    expect(offsets).toEqual([PAGE_GUTTER, PAGE_GUTTER + 100 + PAGE_GAP, PAGE_GUTTER + 200 + 2 * PAGE_GAP, PAGE_GUTTER + 500 + 3 * PAGE_GAP, PAGE_GUTTER + 600 + 3 * PAGE_GAP + PAGE_GUTTER])
  })

  it('finds the page at a position, the nearest in a gap and at either end', () => {
    expect(pageAt(offsets, heights, -50)).toBe(0)
    expect(pageAt(offsets, heights, offsets[2] + 10)).toBe(2)
    expect(pageAt(offsets, heights, offsets[2] - 1)).toBe(1)
    expect(pageAt(offsets, heights, 1e9)).toBe(3)
  })

  it('names the pages within a margin of the view, which is what holds a canvas', () => {
    const many = Array.from({ length: 1000 }, () => 1000)
    const all = pageOffsets(many)
    const [first, last] = windowOf(all, many, 500_000, 800, 800)
    expect(last - first + 1).toBeLessThanOrEqual(4)
    expect(first).toBeGreaterThan(400)
  })

  it('has no pages in a document with none', () => {
    expect(windowOf(pageOffsets([]), [], 0, 800, 800)).toEqual([0, -1])
    expect(currentPageOf(pageOffsets([]), [], 0, 800)).toBe(0)
  })
})

describe('the page the reader is on', () => {
  const heights = Array.from({ length: 10 }, () => 1000)
  const offsets = pageOffsets(heights)

  it('is the page at a third of the way down the view, so a page jumped to is the current one', () => {
    expect(currentPageOf(offsets, heights, 0, 800)).toBe(0)
    expect(currentPageOf(offsets, heights, offsets[4], 800)).toBe(4)
    expect(currentPageOf(offsets, heights, offsets[4] + 600, 800)).toBe(4)
    expect(currentPageOf(offsets, heights, offsets[4] + 800, 800)).toBe(5)
  })

  it('is the last page when scrolled to the end', () => {
    expect(currentPageOf(offsets, heights, offsets[10] - 800, 800)).toBe(9)
  })
})

describe('a page number typed in', () => {
  it('is clamped to the first and last page, and refused when it is not a number', () => {
    expect(clampPage('7', 12)).toBe(7)
    expect(clampPage(' 7 ', 12)).toBe(7)
    expect(clampPage('0', 12)).toBe(1)
    expect(clampPage('-3', 12)).toBe(1)
    expect(clampPage('9999', 12)).toBe(12)
    expect(clampPage('3.9', 12)).toBe(3)
    expect(clampPage('abc', 12)).toBeNull()
    expect(clampPage('', 12)).toBeNull()
    expect(clampPage('5', 0)).toBeNull()
  })
})
