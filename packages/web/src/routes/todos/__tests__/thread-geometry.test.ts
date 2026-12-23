import { describe, expect, it } from "vitest"
import { AVATAR_COLUMN, AVATAR_SIZE, geometryFor, indentOf, lineOf, narrowestBubble, REPLY_STEP, REPLY_STEP_PHONE, replyLines, stepStopped } from "../task-page/thread-geometry"

/* Where the step stops growing: a bubble keeps over half the list, 215px to 360px, whatever the depth. */

describe("the thread geometry", () => {
  it.each([320, 375, 700, 760, 1280])("never leaves a bubble under its least width at %ipx wide, at any depth, desktop or phone", (width) => {
    for (const step of [REPLY_STEP, REPLY_STEP_PHONE]) {
      const geometry = geometryFor(width, step)
      for (let depth = 0; depth <= 60; depth += 1) {
        const bubble = width - AVATAR_COLUMN - indentOf(depth, geometry)
        expect(bubble).toBeGreaterThanOrEqual(Math.min(narrowestBubble(width), width - AVATAR_COLUMN))
      }
    }
  })

  it("asks for more room in a wide list than in a narrow one", () => {
    expect([272, 342, 400, 500, 656, 1280].map(narrowestBubble)).toEqual([215, 215, 220, 275, 360, 360])
  })

  it("steps every level by exactly one step until it stops, then holds", () => {
    const geometry = geometryFor(330, REPLY_STEP)
    expect(geometry.maxDepth).toBe(3)
    expect([0, 1, 2, 3, 4, 5, 20].map((depth) => indentOf(depth, geometry))).toEqual([0, 24, 48, 72, 72, 72, 72])
    expect([2, 3, 4, 20].map((depth) => stepStopped(depth, geometry))).toEqual([false, false, true, true])
  })

  it("is the deeper for the phone's smaller step at the same width", () => {
    expect(geometryFor(330, REPLY_STEP_PHONE).maxDepth).toBe(4)
  })

  it("does not cap before the list is measured, or when it reads zero", () => {
    for (const width of [null, 0]) {
      const geometry = geometryFor(width, REPLY_STEP)
      expect(indentOf(40, geometry)).toBe(40 * REPLY_STEP)
      expect(stepStopped(40, geometry)).toBe(false)
    }
  })

  it("still steps a reply in once on the narrowest phone, where the list is 264px wide", () => {
    expect(geometryFor(264, REPLY_STEP_PHONE).maxDepth).toBe(1)
  })

  it("does not step at all in a list narrower than one bubble", () => {
    const geometry = geometryFor(200, REPLY_STEP)
    expect(geometry.maxDepth).toBe(0)
    expect(indentOf(5, geometry)).toBe(0)
    expect(stepStopped(1, geometry)).toBe(true)
  })
})

/* Which pieces of line stand beside each reply, from the depths in reading order. */
describe("the reply lines", () => {
  const wide = geometryFor(900, REPLY_STEP)

  it("leaves room for a reply's avatar to clear the line it hangs from", () => {
    for (const step of [REPLY_STEP, REPLY_STEP_PHONE]) {
      const geometry = geometryFor(900, step)
      expect(lineOf(0, geometry)).toBe(AVATAR_SIZE / 2)
      expect(indentOf(1, geometry) - lineOf(0, geometry)).toBeGreaterThanOrEqual(8)
    }
  })

  it("ends a level's line at the last reply to that comment", () => {
    // a, b, c all answer the top-level comment.
    expect(replyLines([1, 1, 1], wide)).toEqual([
      { passing: [0], joins: true, starts: false },
      { passing: [0], joins: true, starts: false },
      { passing: [], joins: true, starts: false },
    ])
  })

  it("carries an outer line past the replies nested between two siblings", () => {
    // a > a1 > a1x, a2; then b.
    expect(replyLines([1, 2, 3, 2, 1], wide)).toEqual([
      { passing: [0], joins: true, starts: true },
      { passing: [0, 1], joins: true, starts: true },
      { passing: [0, 1], joins: true, starts: false },
      { passing: [0], joins: true, starts: false },
      { passing: [], joins: true, starts: false },
    ])
  })

  it("does not join one branch's replies to another's", () => {
    // a > a1; b > b1: nothing at the second level runs from a1 to b1.
    expect(replyLines([1, 2, 1, 2], wide).map((line) => line.passing)).toEqual([[0], [0], [], []])
  })

  it("draws no line where the step has stopped: there is nothing to turn in to", () => {
    const narrow = { step: REPLY_STEP_PHONE, maxDepth: 2 }
    expect(replyLines([1, 2, 3, 4, 3, 2], narrow)).toEqual([
      { passing: [], joins: true, starts: true },
      { passing: [1], joins: true, starts: false },
      { passing: [1], joins: false, starts: false },
      { passing: [1], joins: false, starts: false },
      { passing: [1], joins: false, starts: false },
      { passing: [], joins: true, starts: false },
    ])
  })
})
