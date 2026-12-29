import { describe, expect, it } from 'vitest'
import { touchesTopLeft } from '../split-chat-grid'

const BOX = { left: 0, top: 0, width: 1000, height: 600 }
const SPACING = 8

describe('which pane holds the window buttons corner', () => {
  it('is the lone pane, which fills the grid', () => {
    expect(touchesTopLeft({ left: 0, top: 0, width: 1000, height: 600 }, BOX, SPACING, true)).toBe(true)
  })

  it('is the left pane of a side-by-side split, and only it', () => {
    const left = { left: 8, top: 8, width: 488, height: 584 }
    const right = { left: 504, top: 8, width: 488, height: 584 }
    expect(touchesTopLeft(left, BOX, SPACING, false)).toBe(true)
    expect(touchesTopLeft(right, BOX, SPACING, false)).toBe(false)
  })

  it('is the upper pane of a stacked split, not the lower', () => {
    const top = { left: 8, top: 8, width: 984, height: 288 }
    const bottom = { left: 8, top: 304, width: 984, height: 288 }
    expect(touchesTopLeft(top, BOX, SPACING, false)).toBe(true)
    expect(touchesTopLeft(bottom, BOX, SPACING, false)).toBe(false)
  })

  it('is the upper left cell of a grid', () => {
    const cells = [
      { left: 0, top: 0, width: 496, height: 296 },
      { left: 504, top: 0, width: 496, height: 296 },
      { left: 0, top: 304, width: 496, height: 296 },
      { left: 504, top: 304, width: 496, height: 296 },
    ]
    expect(cells.map((cell) => touchesTopLeft(cell, BOX, SPACING, false))).toEqual([true, false, false, false])
  })
})
