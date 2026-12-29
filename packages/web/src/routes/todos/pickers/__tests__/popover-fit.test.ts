import { describe, expect, it } from "vitest"
import { fitPopover } from "../popover-fit"

const box = { top: 100, right: 900, bottom: 600 }

describe("fitPopover", () => {
  it("leaves a popover that fits where it is, free to grow to the box's edge", () => {
    expect(fitPopover({ top: 200, right: 500, bottom: 400 }, box)).toEqual({ shift: 0, shiftLeft: 0, maxHeight: 392 })
  })

  it("moves up and left to stay inside the box", () => {
    expect(fitPopover({ top: 400, right: 950, bottom: 700 }, box)).toEqual({ shift: -108, shiftLeft: 58, maxHeight: 300 })
  })

  it("starts at the top of a box it is taller than, and scrolls the rest", () => {
    expect(fitPopover({ top: 300, right: 500, bottom: 900 }, box)).toEqual({ shift: -192, shiftLeft: 0, maxHeight: 484 })
  })

  it("moves down when it starts above the box", () => {
    expect(fitPopover({ top: 40, right: 500, bottom: 240 }, box).shift).toBe(68)
  })

  it("keeps the top in view when it runs past both ends", () => {
    expect(fitPopover({ top: 50, right: 500, bottom: 900 }, box)).toEqual({ shift: 58, shiftLeft: 0, maxHeight: 484 })
  })
})
