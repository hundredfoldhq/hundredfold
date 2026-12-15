import { describe, expect, it } from "vitest"
import { AVATAR_COLUMN, geometryFor, indentOf, MIN_BUBBLE, REPLY_STEP, REPLY_STEP_PHONE, stepStopped } from "../task-page/thread-geometry"

/* Where the step stops growing: a bubble is never narrower than about 220px, whatever the depth or the width. */

describe("the thread geometry", () => {
  it.each([320, 375, 700, 760, 1280])("never leaves a bubble under 220px at %ipx wide, at any depth, desktop or phone", (width) => {
    for (const step of [REPLY_STEP, REPLY_STEP_PHONE]) {
      const geometry = geometryFor(width, step)
      for (let depth = 0; depth <= 60; depth += 1) {
        const bubble = width - AVATAR_COLUMN - indentOf(depth, geometry)
        expect(bubble).toBeGreaterThanOrEqual(Math.min(MIN_BUBBLE, width - AVATAR_COLUMN))
      }
    }
  })

  it("steps every level by exactly one step until it stops, then holds", () => {
    const geometry = geometryFor(296, REPLY_STEP)
    expect(geometry.maxDepth).toBe(3)
    expect([0, 1, 2, 3, 4, 5, 20].map((depth) => indentOf(depth, geometry))).toEqual([0, 16, 32, 48, 48, 48, 48])
    expect([2, 3, 4, 20].map((depth) => stepStopped(depth, geometry))).toEqual([false, false, true, true])
  })

  it("is the deeper for the phone's smaller step at the same width", () => {
    expect(geometryFor(296, REPLY_STEP_PHONE).maxDepth).toBe(4)
  })

  it("does not cap before the list is measured, or when it reads zero", () => {
    for (const width of [null, 0]) {
      const geometry = geometryFor(width, REPLY_STEP)
      expect(indentOf(40, geometry)).toBe(640)
      expect(stepStopped(40, geometry)).toBe(false)
    }
  })

  it("does not step at all in a list narrower than one bubble", () => {
    const geometry = geometryFor(200, REPLY_STEP)
    expect(geometry.maxDepth).toBe(0)
    expect(indentOf(5, geometry)).toBe(0)
    expect(stepStopped(1, geometry)).toBe(true)
  })
})
