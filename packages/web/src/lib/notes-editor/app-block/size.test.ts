import { describe, expect, it } from 'vitest'
import { drawnSize, FIRST, resized } from './size'

describe('how large an app in a note is drawn', () => {
  it.each([
    [320, 240, 320, 240],
    [0, 360, 0, 360],
    [10, 5, 240, 160],
    [99_999, 99_999, 2400, 2400],
    [-5, 0, 0, 160],
    [NaN, Infinity, 0, FIRST.height],
    ['wide', null, 0, FIRST.height],
  ])('is within the limits for %s by %s', (width, height, drawnWidth, drawnHeight) => {
    expect(drawnSize(width, height)).toEqual({ width: drawnWidth, height: drawnHeight })
  })
})

describe('dragging an edge of it', () => {
  const drawn = { width: 400, height: 300 }

  it('changes what that edge moves, and the corner both', () => {
    expect(resized('right', drawn, { x: 50.4, y: 90 }, 672, 400)).toEqual({ width: 450 })
    expect(resized('bottom', drawn, { x: 50, y: 90 }, 672, 400)).toEqual({ height: 390 })
    expect(resized('corner', drawn, { x: -50, y: -90 }, 672, 400)).toEqual({ width: 350, height: 210 })
  })

  it('stops at the limits, and at the edge of the note is as wide as that, whatever it comes to be', () => {
    expect(resized('corner', drawn, { x: -900, y: -900 }, 672, 400)).toEqual({ width: 240, height: 160 })
    expect(resized('right', drawn, { x: 263, y: 0 }, 672, 400)).toEqual({ width: 663 })
    expect(resized('right', drawn, { x: 264, y: 0 }, 672, 400)).toEqual({ width: 0 })
    expect(resized('right', drawn, { x: 900, y: 0 }, 672, 400)).toEqual({ width: 0 })
  })
  it('keeps the width it had on a wider screen, where the note is narrower than that and it is not made narrower here', () => {
    const narrow = { width: 512, height: 300 }
    expect(resized('corner', narrow, { x: 0, y: 60 }, 512, 640)).toEqual({ height: 360 })
    expect(resized('corner', narrow, { x: 3, y: 60 }, 512, 640)).toEqual({ height: 360 })
    expect(resized('corner', narrow, { x: -60, y: 0 }, 512, 640)).toEqual({ width: 452, height: 300 })
  })
})
