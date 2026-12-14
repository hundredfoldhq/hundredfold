import { describe, expect, it } from 'vitest'
import { touchesTopRight } from '../split-chat-grid'

const BOX = { left: 0, top: 0, width: 1000, height: 600 }
const SPACING = 8

describe('which pane holds the window controls corner', () => {
  it('is the lone pane, which fills the grid', () => {
    expect(touchesTopRight({ left: 0, top: 0, width: 1000, height: 600 }, BOX, SPACING, true)).toBe(true)
  })

  it('is the right pane of a side-by-side split, and only it', () => {
    const left = { left: 8, top: 8, width: 488, height: 584 }
    const right = { left: 504, top: 8, width: 488, height: 584 }
    expect(touchesTopRight(left, BOX, SPACING, false)).toBe(false)
    expect(touchesTopRight(right, BOX, SPACING, false)).toBe(true)
  })

  it('is the upper pane of a stacked split, not the lower', () => {
    const top = { left: 8, top: 8, width: 984, height: 288 }
    const bottom = { left: 8, top: 304, width: 984, height: 288 }
    expect(touchesTopRight(top, BOX, SPACING, false)).toBe(true)
    expect(touchesTopRight(bottom, BOX, SPACING, false)).toBe(false)
  })

  it('is the top-right cell of a grid of rows and columns', () => {
    const cells = [
      { left: 8, top: 8, width: 488, height: 288 },
      { left: 504, top: 8, width: 488, height: 288 },
      { left: 8, top: 304, width: 488, height: 288 },
      { left: 504, top: 304, width: 488, height: 288 },
    ]
    expect(cells.map((cell) => touchesTopRight(cell, BOX, SPACING, false))).toEqual([false, true, false, false])
  })

  it('is the wide upper pane over two lower ones', () => {
    expect(touchesTopRight({ left: 8, top: 8, width: 984, height: 288 }, BOX, SPACING, false)).toBe(true)
    expect(touchesTopRight({ left: 504, top: 304, width: 488, height: 288 }, BOX, SPACING, false)).toBe(false)
  })

  it('is the top-right pane of a grid whose outer panes are flush with its edges', () => {
    const left = { left: 0, top: 0, width: 496, height: 600 }
    const right = { left: 504, top: 0, width: 496, height: 600 }
    const lowerRight = { left: 504, top: 304, width: 496, height: 296 }
    expect(touchesTopRight(left, BOX, SPACING, false)).toBe(false)
    expect(touchesTopRight(right, BOX, SPACING, false)).toBe(true)
    expect(touchesTopRight(lowerRight, BOX, SPACING, false)).toBe(false)
  })

  it('is no pane that stops a gutter or more short of the corner', () => {
    expect(touchesTopRight({ left: 0, top: 0, width: 984, height: 600 }, BOX, SPACING, false)).toBe(false)
    expect(touchesTopRight({ left: 504, top: 16, width: 496, height: 584 }, BOX, SPACING, false)).toBe(false)
  })
})
